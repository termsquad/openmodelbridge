package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"strings"
)

type responseCall struct {
	Type, ID, Name, Arguments, Status, Namespace string
	Call                                         string `json:"call_id"`
}

type streamedCall struct {
	responseCall
	outputIndex   *int
	argumentsDone bool
}

// Only the final ordered list of completed calls may reach the Chat adapter.
// Text and private reasoning items do not participate in tool delivery.
func completedCalls(calls []streamedCall, output []responseCall) bool {
	i := 0
	for index, item := range output {
		switch item.Type {
		case "message", "reasoning":
		case "function_call":
			if i >= len(calls) || item.Status != "completed" || item != calls[i].responseCall ||
				calls[i].outputIndex != nil && *calls[i].outputIndex != index {
				return false
			}
			i++
		default:
			return false
		}
	}
	return i == len(calls)
}

// Responses-only routes feed the same text and validated tool group as Chat
// Completions. Ignore private reasoning items and never forward raw events.
func responseReader(src io.Reader) io.ReadCloser {
	reader, writer := io.Pipe()
	go func() {
		defer writer.Close()
		scan := bufio.NewScanner(src)
		scan.Buffer(nil, 1<<20)
		var calls []streamedCall
		ids := map[string]int{}
		var argumentBytes int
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
				Name                   *string
				Call                   *string `json:"call_id"`
				OutputIndex            *int    `json:"output_index"`
				Item                   responseCall
				Response               struct {
					Status            string
					IncompleteDetails struct {
						Reason string
					} `json:"incomplete_details"`
					Output []responseCall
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
			var call *streamedCall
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
				if item.Type != "function_call" || !validID.MatchString(item.ID) || item.Namespace != "" ||
					item.Status != "" && item.Status != "in_progress" || len(calls) >= 128 {
					return
				}
				if _, ok := ids[item.ID]; ok {
					return
				}
				argumentBytes += len(item.Arguments)
				if argumentBytes > 4<<20 {
					return
				}
				ids[item.ID] = len(calls)
				calls = append(calls, streamedCall{responseCall: item})
				call = &calls[len(calls)-1]
			case "response.function_call_arguments.delta", "response.function_call_arguments.done":
				i, ok := ids[event.ID]
				if !ok || calls[i].Status == "completed" || calls[i].argumentsDone {
					return
				}
				call = &calls[i]
				if event.Type == "response.function_call_arguments.done" {
					if call.Arguments != event.Arguments {
						return
					}
					call.argumentsDone = true
				} else {
					argumentBytes += len(event.Delta)
					if argumentBytes > 4<<20 {
						return
					}
					call.Arguments += event.Delta
				}
			case "response.output_item.done":
				item := event.Item
				if item.Type == "function_call" {
					i, ok := ids[item.ID]
					if !ok || calls[i].Status == "completed" {
						return
					}
					call = &calls[i]
					call.Status = "completed"
					if item != call.responseCall {
						return
					}
				} else if item.Type != "message" && item.Type != "reasoning" {
					return
				}
			case "response.completed", "response.incomplete":
				resp := event.Response
				if !completedCalls(calls, resp.Output) {
					return
				}
				stop := "stop"
				if event.Type == "response.incomplete" {
					// Even a closed tool item is unsafe in a partial turn.
					if resp.Status != "incomplete" || resp.IncompleteDetails.Reason != "max_output_tokens" || len(calls) != 0 {
						return
					}
					stop = "length"
				} else if resp.Status != "completed" || resp.IncompleteDetails.Reason != "" {
					return
				} else if len(calls) > 0 {
					// The shared Chat validator checks the complete group against
					// the allowed tool names, call IDs and JSON argument objects.
					group := make([]obj, len(calls))
					for i, call := range calls {
						group[i] = obj{"index": i, "type": "function", "id": call.Call,
							"function": obj{"name": call.Name, "arguments": call.Arguments}}
					}
					if !emit(obj{"tool_calls": group}, "", nil) {
						return
					}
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
			if call != nil {
				// Optional metadata must agree across the stream and with the
				// final output position, including preceding reasoning items.
				if event.ID != "" && event.ID != call.ID || event.Name != nil && *event.Name != call.Name ||
					event.Call != nil && *event.Call != call.Call {
					return
				}
				if event.OutputIndex != nil {
					if call.outputIndex != nil && *call.outputIndex != *event.OutputIndex {
						return
					}
					call.outputIndex = event.OutputIndex
				}
			}
		}
	}()
	return reader
}
