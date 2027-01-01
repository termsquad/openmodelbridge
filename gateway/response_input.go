package main

import (
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
)

type obj = map[string]any

// Explicit allowlist for the pinned HTTP client. Metadata, cache keys and
// raw reasoning preferences stay local. The selected adapter maps supported efforts.
type responseRequest struct {
	Model         string
	Instructions  string
	Stream, Store bool
	Input         []responseItem
	Tools         []responseTool
	ToolChoice    string `json:"tool_choice"`
	Parallel      bool   `json:"parallel_tool_calls"`
	Max           int    `json:"max_output_tokens"`
	Include       []string
	Reasoning     json.RawMessage
	Cache         string          `json:"prompt_cache_key"`
	Metadata      json.RawMessage `json:"client_metadata"`
	StreamOptions json.RawMessage `json:"stream_options"`
}

type functionName struct{ Name, Namespace string }

type responseTool struct {
	Type, Name, Description string
	Parameters              json.RawMessage
	Strict                  bool
	Tools                   []responseTool
}

type responseItem struct {
	Type, Role, Name, Namespace, Arguments, ID, Status, Phase string
	Input                                                     *string
	Call                                                      string `json:"call_id"`
	Output                                                    *string
	Content                                                   []struct{ Type, Text string }
}

var toolName = regexp.MustCompile("^[A-Za-z0-9_-]{1,64}$")

// Give each function a unique wire name and restore its namespace on return.
func (r responseRequest) messages() (obj, map[string]functionName) {
	if !r.Stream || r.Store || r.Max < 0 || (r.ToolChoice != "" && r.ToolChoice != "auto") {
		return nil, nil
	}
	max := r.Max
	if max == 0 {
		max = 8192
	}
	out := obj{"stream": true, "max_tokens": max}
	names := make(map[string]functionName)
	var definitions []obj
	for _, group := range r.Tools {
		ns := ""
		functions := []responseTool{group}
		if group.Type == "namespace" {
			if !toolName.MatchString(group.Name) || len(group.Tools) == 0 {
				return nil, nil
			}
			ns = group.Name
			functions = group.Tools
		}
		for _, fn := range functions {
			wire := fn.Name
			if ns != "" {
				wire = ns + "__" + fn.Name
			}
			if fn.Type != "function" || !toolName.MatchString(wire) || !toolName.MatchString(fn.Name) ||
				names[wire].Name != "" || len(fn.Parameters) == 0 || fn.Parameters[0] != '{' {
				return nil, nil
			}
			names[wire] = functionName{fn.Name, ns}
			definitions = append(definitions, obj{"name": wire, "description": fn.Description, "input_schema": fn.Parameters})
		}
	}
	if len(definitions) > 0 {
		out["tools"] = definitions
		out["tool_choice"] = obj{"type": "auto", "disable_parallel_tool_use": !r.Parallel}
	}
	var messages []obj
	var blocks []obj
	role := ""
	appendBlock := func(next string, block obj) {
		if role != next {
			role, blocks = next, nil
			messages = append(messages, obj{"role": role})
		}
		blocks = append(blocks, block)
		messages[len(messages)-1]["content"] = blocks
	}
	system := r.Instructions
	pending := map[string]string{}
	wireIDs := map[string]string{}
	seen := map[string]bool{}
	serial := 0
	for _, item := range r.Input {
		if item.Status != "" && item.Status != "completed" {
			return nil, nil
		}
		if item.Input != nil && item.Type != "custom_tool_call" {
			return nil, nil
		}
		switch item.Type {
		case "message":
			if len(pending) > 0 || len(item.Content) == 0 {
				return nil, nil
			}
			for _, part := range item.Content {
				if part.Text == "" || (part.Type != "input_text" && part.Type != "output_text") {
					return nil, nil
				}
				switch item.Role {
				case "system", "developer":
					// Codex appends developer instructions on resume. Messages
					// has a single system field. Preserve instruction order there.
					if part.Type != "input_text" || (item.Role == "system" && len(messages) > 0) {
						return nil, nil
					}
					if system != "" {
						system += "\n\n"
					}
					system += part.Text
				case "user", "assistant":
					appendBlock(item.Role, obj{"type": "text", "text": part.Text})
				default:
					return nil, nil
				}
			}
		case "function_call", "custom_tool_call":
			if len(pending) > 0 && role == "user" {
				return nil, nil
			}
			wire := item.Name
			if item.Namespace != "" {
				wire = item.Namespace + "__" + item.Name
			}
			if !validID.MatchString(item.Call) || pending[item.Call] != "" {
				return nil, nil
			}
			var input any
			if item.Type == "custom_tool_call" {
				// Historical custom calls never register a callable tool on the destination.
				if (item.Name != "apply_patch" && item.Name != "exec") || item.Namespace != "" || item.Input == nil || *item.Input == "" || item.Arguments != "" {
					return nil, nil
				}
				input = obj{"input": *item.Input}
			} else {
				fn, ok := names[wire]
				if !ok || fn.Name != item.Name || fn.Namespace != item.Namespace ||
					!json.Valid([]byte(item.Arguments)) || !strings.HasPrefix(strings.TrimSpace(item.Arguments), "{") {
					return nil, nil
				}
				input = json.RawMessage(item.Arguments)
			}
			// Older histories may reuse an ID after the previous result. Keep
			// each pair distinct in the outgoing copy without editing the rollout.
			id := item.Call
			for seen[id] {
				serial++
				id = "omb_call_" + strconv.Itoa(serial)
			}
			seen[id], wireIDs[item.Call], pending[item.Call] = true, id, item.Type+"_output"
			appendBlock("assistant", obj{"type": "tool_use", "id": id, "name": wire, "input": input})
		case "function_call_output", "custom_tool_call_output":
			if pending[item.Call] != item.Type || item.Output == nil {
				return nil, nil
			}
			delete(pending, item.Call)
			appendBlock("user", obj{"type": "tool_result", "tool_use_id": wireIDs[item.Call], "content": *item.Output})
		default:
			return nil, nil
		}
	}
	if len(pending) > 0 || role != "user" || messages[0]["role"] != "user" {
		return nil, nil
	}
	if system != "" {
		out["system"] = system
	}
	out["messages"] = messages
	return out, names
}
