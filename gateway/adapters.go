package main

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
)

func validAgent(src *http.Request) bool {
	agent := src.UserAgent()
	if len(src.Header.Values("User-Agent")) != 1 || agent == "" || len(agent) > 512 || strings.HasPrefix(agent, "Go-http-client/") {
		return false
	}
	return true
}

func copyAgent(dst, src *http.Request) bool {
	if !validAgent(src) {
		return false
	}
	dst.Header.Set("User-Agent", src.UserAgent())
	return true
}

type protocol int

const (
	messagesAPI protocol = iota
	chatAPI
	responsesAPI
)

func (s *gateway) endpoint(slot int, model string, codex bool) (string, protocol, capability) {
	p := s.Providers[slot]
	api, path := messagesAPI, messagePath(slot, "/v1/messages")
	switch {
	case slot == zai && codex:
		api, path = responsesAPI, "/api/v1/responses"
	case slot == kimi && codex:
		api, path = responsesAPI, "/v1/responses"
	case slot >= len(codes) || slot == stencil || slot == openDesign && !strings.HasPrefix(model, "claude-") || slot == stepfun && strings.HasSuffix(p.Variant, "api"):
		api, path = chatAPI, "/v1/chat/completions"
		if slot >= len(codes) {
			path = "/chat/completions"
		}
	}
	return s.origins[slot] + path, api, p.Details[model]
}

func (c capability) effort(value string) string {
	if slices.Contains(c.Efforts, value) {
		return value
	}
	if value == "xhigh" && slices.Contains(c.Efforts, "max") {
		return "max"
	}
	return ""
}

// Use the same validated Messages representation for both clients. Build a
// fresh external request so private metadata, cache identifiers and client
// credentials never become fields of a third-party request.
func adapt(slot int, api protocol, c capability, body []byte, reasoning json.RawMessage) ([]byte, map[string]bool) {
	var request struct {
		Model    string
		Stream   bool
		Max      int `json:"max_tokens"`
		Messages []struct {
			Role    string
			Content json.RawMessage
		}
		System json.RawMessage
		Tools  []struct {
			Name, Description, Type string
			Schema                  json.RawMessage `json:"input_schema"`
		}
		ToolChoice struct {
			Type, Name string
			Serial     bool `json:"disable_parallel_tool_use"`
		} `json:"tool_choice"`
		OutputConfig struct{ Effort string } `json:"output_config"`
		Thinking     struct{ Type string }
		Temperature  *float64
		TopP         *float64 `json:"top_p"`
	}
	if json.Unmarshal(body, &request) != nil || request.Max < 0 {
		return nil, nil
	}
	var effort struct{ Effort string }
	if len(reasoning) > 0 && json.Unmarshal(reasoning, &effort) != nil {
		return nil, nil
	}
	if effort.Effort == "" {
		effort.Effort = request.OutputConfig.Effort
	}
	level := c.effort(effort.Effort)
	if request.Thinking.Type == "disabled" || level == "none" {
		if slot == zai {
			level = "low"
		} else if slot == kimi && strings.HasPrefix(request.Model, "k3.1-pro") || slot == minimax && (request.Model == "MiniMax-M4" || request.Model == "MiniMax-M3.1-Flash") {
			return nil, nil
		} else {
			level = ""
		}
	}
	max := request.Max
	if c.Output > 0 && max > c.Output {
		max = c.Output
	}
	names := map[string]bool{}
	for _, fn := range request.Tools {
		if !toolName.MatchString(fn.Name) || names[fn.Name] || !strings.HasPrefix(strings.TrimSpace(string(fn.Schema)), "{") || fn.Type != "" && fn.Type != "custom" {
			return nil, nil
		}
		names[fn.Name] = true
	}
	if api == messagesAPI {
		var raw map[string]json.RawMessage
		if json.Unmarshal(body, &raw) != nil {
			return nil, nil
		}
		for k := range raw {
			switch k {
			case "model", "stream", "messages", "system", "tools", "tool_choice", "max_tokens", "temperature", "top_p", "stop_sequences", "thinking", "output_config":
			default:
				delete(raw, k)
			}
		}
		if max > 0 {
			raw["max_tokens"], _ = json.Marshal(max)
		}
		delete(raw, "output_config")
		delete(raw, "thinking")
		if level != "" {
			raw["output_config"], _ = json.Marshal(obj{"effort": level})
			if slot == wafer || slot == deepseek || slot == kimi || slot == zai {
				raw["thinking"] = json.RawMessage(`{"type":"enabled"}`)
			}
		} else if (request.Thinking.Type == "disabled" || effort.Effort == "none" && slices.Contains(c.Efforts, "none")) && (slot == deepseek || slot == wafer || slot == minimax) {
			raw["thinking"] = json.RawMessage(`{"type":"disabled"}`)
		}
		if slot == kimi && strings.HasPrefix(request.Model, "k3.1-pro") || slot == minimax && (request.Model == "MiniMax-M4" || request.Model == "MiniMax-M3.1-Flash") {
			raw["thinking"] = json.RawMessage(`{"type":"adaptive"}`)
		}
		out, _ := json.Marshal(raw)
		return out, names
	}
	out := obj{"model": request.Model, "stream": request.Stream}
	if api == chatAPI {
		if request.Temperature != nil {
			out["temperature"] = *request.Temperature
		}
		if request.TopP != nil {
			out["top_p"] = *request.TopP
		}
		if max > 0 {
			out["max_tokens"] = max
		}
		if level != "" {
			out["reasoning_effort"] = level
		}
		if request.Stream && slot != stencil && slot < len(codes) {
			out["stream_options"] = obj{"include_usage": true}
		}
	} else {
		out["store"] = false
		if slot == kimi && strings.HasPrefix(request.Model, "k3.1-pro") && level == "" {
			level = "high"
		}
		if max > 0 {
			out["max_output_tokens"] = max
		}
		if level != "" {
			out["reasoning"] = obj{"effort": level}
		}
	}
	var tools []obj
	for _, fn := range request.Tools {
		function := obj{"name": fn.Name, "description": fn.Description, "parameters": fn.Schema}
		if api == chatAPI {
			tools = append(tools, obj{"type": "function", "function": function})
		} else {
			function["type"] = "function"
			tools = append(tools, function)
		}
	}
	if len(tools) > 0 {
		out["tools"] = tools
		switch request.ToolChoice.Type {
		case "", "auto":
			out["tool_choice"] = "auto"
		case "any":
			out["tool_choice"] = "required"
		case "none":
			out["tool_choice"] = "none"
		case "tool":
			if !names[request.ToolChoice.Name] {
				return nil, nil
			}
			choice := obj{"type": "function", "name": request.ToolChoice.Name}
			if api == chatAPI {
				choice = obj{"type": "function", "function": obj{"name": request.ToolChoice.Name}}
			}
			out["tool_choice"] = choice
		default:
			return nil, nil
		}
		if request.ToolChoice.Serial {
			out["parallel_tool_calls"] = false
		}
	}
	var messages []obj
	if len(request.System) > 0 {
		text, ok := textContent(request.System)
		if !ok {
			return nil, nil
		}
		if api == chatAPI {
			messages = append(messages, obj{"role": "system", "content": text})
		} else {
			out["instructions"] = text
		}
	}
	pending := map[string]bool{}
	seen := map[string]bool{}
	for _, turn := range request.Messages {
		if turn.Role != "user" && turn.Role != "assistant" {
			return nil, nil
		}
		var blocks []messageBlock
		if json.Unmarshal(turn.Content, &blocks) != nil {
			var text string
			if json.Unmarshal(turn.Content, &text) != nil {
				return nil, nil
			}
			blocks = []messageBlock{{Type: "text", Text: text}}
		}
		var text, thinking strings.Builder
		var calls []obj
		for _, block := range blocks {
			switch block.Type {
			case "text":
				if len(pending) > 0 && turn.Role != "assistant" {
					return nil, nil
				}
				text.WriteString(block.Text)
			case "thinking":
				if turn.Role != "assistant" || block.Signature != "" || text.Len() > 0 || len(calls) > 0 {
					return nil, nil
				}
				thinking.WriteString(block.Thinking)
			case "tool_use":
				if turn.Role != "assistant" || !validID.MatchString(block.ID) || seen[block.ID] || !toolName.MatchString(block.Name) || !strings.HasPrefix(strings.TrimSpace(string(block.Input)), "{") {
					return nil, nil
				}
				pending[block.ID], seen[block.ID] = true, true
				fn := obj{"name": block.Name, "arguments": string(block.Input)}
				if api == chatAPI {
					calls = append(calls, obj{"type": "function", "id": block.ID, "function": fn})
				} else {
					fn["type"], fn["call_id"] = "function_call", block.ID
					calls = append(calls, fn)
				}
			case "tool_result":
				if turn.Role != "user" || !pending[block.ToolID] || text.Len() > 0 {
					return nil, nil
				}
				delete(pending, block.ToolID)
				result, ok := textContent(block.Content)
				if !ok {
					return nil, nil
				}
				if api == chatAPI {
					messages = append(messages, obj{"role": "tool", "tool_call_id": block.ToolID, "content": result})
				} else {
					messages = append(messages, obj{"type": "function_call_output", "call_id": block.ToolID, "output": result})
				}
			default:
				return nil, nil
			}
		}
		if api == chatAPI {
			if text.Len() > 0 || len(calls) > 0 {
				msg := obj{"role": turn.Role, "content": text.String()}
				if len(calls) > 0 {
					msg["tool_calls"] = calls
				}
				if thinking.Len() > 0 && slot == stencil {
					msg["reasoning_content"] = thinking.String()
				}
				messages = append(messages, msg)
			}
		} else {
			if text.Len() > 0 {
				messages = append(messages, obj{"role": turn.Role, "content": text.String()})
			}
			messages = append(messages, calls...)
		}
	}
	if len(request.Messages) == 0 || len(messages) == 0 || len(pending) > 0 {
		return nil, nil
	}
	if api == chatAPI {
		out["messages"] = messages
	} else {
		out["input"] = messages
	}
	data, err := json.Marshal(out)
	if err != nil {
		return nil, nil
	}
	return data, names
}

type messageBlock struct {
	Type, Text, Name, ID, Thinking, Signature string
	ToolID                                    string `json:"tool_use_id"`
	Content, Input                            json.RawMessage
}

func textContent(raw json.RawMessage) (string, bool) {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return text, true
	}
	var blocks []messageBlock
	if json.Unmarshal(raw, &blocks) != nil {
		return "", false
	}
	var result strings.Builder
	for _, b := range blocks {
		if b.Type != "text" {
			return "", false
		}
		result.WriteString(b.Text)
	}
	return result.String(), true
}
