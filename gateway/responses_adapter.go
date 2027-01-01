package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"strings"
)

// Responses-only routes feed the same text and validated tool group as Chat
// Completions. Ignore private reasoning items and never forward raw events.
func responseReader(src io.Reader) io.ReadCloser {
	reader, writer := io.Pipe()
	go func() {
		defer writer.Close()
		scan := bufio.NewScanner(src)
		scan.Buffer(nil, 1<<20)
		var calls []string
		ids := map[string]int{}
		arguments := map[string]string{}
		identities := map[string][2]string{}
		emit := func(delta obj, stop string, usage obj) bool {
			b, err := json.Marshal(obj{"choices": []obj{{"index": 0, "delta": delta, "finish_reason": stop}}, "usage": usage})
			if err != nil {
				return false
			}
			_, err = fmt.Fprintf(writer, "data: %s\n\n", b)
			return err == nil
		}
		var eventName string
		for scan.Scan() {
			line := scan.Text()
			if strings.HasPrefix(line, "event:") {
				eventName = strings.TrimSpace(line[6:])
				continue
			}
			if line == "" || strings.HasPrefix(line, ":") {
				continue
			}
			if !strings.HasPrefix(line, "data:") {
				return
			}
			var event struct {
				Type, Delta, Arguments string
				ID                     string `json:"item_id"`
				Item                   struct {
					Type, ID, Name, Arguments string
					Call                      string `json:"call_id"`
				}
				Response struct {
					Status            string
					IncompleteDetails struct {
						Reason string
					} `json:"incomplete_details"`
					Output []struct{ Type string }
					Usage  struct {
						Input   int `json:"input_tokens"`
						Output  int `json:"output_tokens"`
						Details struct {
							Cached int `json:"cached_tokens"`
						} `json:"input_tokens_details"`
					}
				}
			}
			if json.Unmarshal([]byte(strings.TrimSpace(line[5:])), &event) != nil || eventName != "" && eventName != event.Type {
				return
			}
			eventName = ""
			switch event.Type {
			case "response.created", "response.in_progress", "response.content_part.added", "response.content_part.done", "response.output_text.done", "response.reasoning_summary_text.delta", "response.reasoning_summary_text.done", "response.reasoning_summary_part.added", "response.reasoning_summary_part.done", "response.reasoning_text.delta", "response.reasoning_text.done":
			case "response.output_text.delta":
				if !emit(obj{"content": event.Delta}, "", nil) {
					return
				}
			case "response.output_item.added":
				item := event.Item
				if item.Type == "message" || item.Type == "reasoning" {
					continue
				}
				if item.Type != "function_call" || item.ID == "" || len(calls) >= 128 {
					return
				}
				if _, ok := ids[item.ID]; ok {
					return
				}
				ids[item.ID] = len(calls)
				calls = append(calls, item.ID)
				arguments[item.ID] = item.Arguments
				identities[item.ID] = [2]string{item.Call, item.Name}
				if !emit(obj{"tool_calls": []obj{{"index": ids[item.ID], "type": "function", "id": item.Call, "function": obj{"name": item.Name, "arguments": item.Arguments}}}}, "", nil) {
					return
				}
			case "response.function_call_arguments.delta":
				i, ok := ids[event.ID]
				if !ok || len(arguments[event.ID])+len(event.Delta) > 4<<20 {
					return
				}
				arguments[event.ID] += event.Delta
				if !emit(obj{"tool_calls": []obj{{"index": i, "function": obj{"arguments": event.Delta}}}}, "", nil) {
					return
				}
			case "response.function_call_arguments.done":
				if _, ok := ids[event.ID]; !ok || arguments[event.ID] != event.Arguments {
					return
				}
			case "response.output_item.done":
				if event.Item.Type == "function_call" {
					if _, ok := ids[event.Item.ID]; !ok || event.Item.Arguments != arguments[event.Item.ID] || identities[event.Item.ID] != [2]string{event.Item.Call, event.Item.Name} {
						return
					}
					delete(ids, event.Item.ID)
				} else if event.Item.Type != "message" && event.Item.Type != "reasoning" {
					return
				}
			case "response.completed", "response.incomplete":
				resp := event.Response
				if len(ids) != 0 {
					return
				}
				stop := "stop"
				if event.Type == "response.incomplete" {
					// Even a closed tool item is unsafe in a partial turn.
					if resp.Status != "incomplete" || resp.IncompleteDetails.Reason != "max_output_tokens" || len(calls) != 0 {
						return
					}
					for _, item := range resp.Output {
						if item.Type != "message" && item.Type != "reasoning" {
							return
						}
					}
					stop = "length"
				} else if resp.Status != "completed" || resp.IncompleteDetails.Reason != "" {
					return
				} else if len(calls) > 0 {
					stop = "tool_calls"
				}
				u := resp.Usage
				if emit(obj{}, stop, obj{"prompt_tokens": u.Input, "completion_tokens": u.Output, "prompt_tokens_details": obj{"cached_tokens": u.Details.Cached}}) {
					fmt.Fprint(writer, "data: [DONE]\n\n")
				}
				return
			default:
				return
			}
		}
	}()
	return reader
}
