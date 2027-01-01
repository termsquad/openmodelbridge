package main

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
)

// Stream text immediately. Hold the bounded group of tool calls until the
// provider confirms the stop reason and ends the message successfully.
func respondSSE(w http.ResponseWriter, src io.Reader, tools map[string]functionName, history ...responseItem) {
	respondProviderSSE(w, src, tools, 0, history...)
}

func respondProviderSSE(w http.ResponseWriter, src io.Reader, tools map[string]functionName, slot int, history ...responseItem) {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		reject(w, 500)
		return
	}
	id := "resp_" + hex.EncodeToString(nonce[:])
	w.Header().Set("Content-Type", "text/event-stream")
	seq := 0
	send := func(kind string, data obj) bool {
		data["type"] = "response." + kind
		data["sequence_number"] = seq
		seq++
		b, err := json.Marshal(data)
		if err != nil {
			return false
		}
		if _, err = fmt.Fprintf(w, "event: response.%s\ndata: %s\n\n", kind, b); err != nil {
			return false
		}
		w.(http.Flusher).Flush()
		return true
	}
	complete := false
	// Only fixed descriptions may reach the terminal. Provider errors,
	// unknown block names and malformed events can contain private data.
	failure := "Invalid provider event sequence."
	defer func() {
		if !complete {
			send("failed", obj{"response": obj{"id": id, "status": "failed", "error": obj{"code": "server_error", "message": failure}}})
		}
	}()
	scan := bufio.NewScanner(src)
	scan.Buffer(nil, 1<<20)
	var item obj
	var calls []obj
	callIDs := map[string]bool{}
	previous := map[string]bool{}
	for _, prior := range history {
		if prior.Call != "" {
			previous[prior.Call] = true
		}
	}
	callBytes := 0
	var part strings.Builder
	var data strings.Builder
	var event, kind, itemID string
	var began, ended, hasTool, limited bool
	index, in, out, cached := 0, 0, 0, 0
	offset := 0
	thinking := false
	for scan.Scan() {
		line := scan.Text()
		if strings.HasPrefix(line, "event:") {
			event = strings.TrimSpace(line[6:])
			continue
		}
		if line == "data" || strings.HasPrefix(line, "data:") {
			value := strings.TrimPrefix(strings.TrimPrefix(line, "data"), ":")
			if data.Len()+len(value)+1 > 1<<20 {
				failure = "Malformed provider event."
				return
			}
			data.WriteString(strings.TrimPrefix(value, " "))
			data.WriteByte('\n')
			continue
		}
		if line != "" {
			continue
		}
		if data.Len() == 0 {
			event = ""
			continue
		}
		var e struct {
			Type    string
			Index   int
			Message struct {
				Usage struct {
					Input  int `json:"input_tokens"`
					Read   int `json:"cache_read_input_tokens"`
					Create int `json:"cache_creation_input_tokens"`
				}
			}
			Block struct {
				Type, Text, Name, ID string
				Input                json.RawMessage
			} `json:"content_block"`
			Delta struct {
				Type, Text string
				JSON       string `json:"partial_json"`
				Stop       string `json:"stop_reason"`
			}
			Usage struct {
				Output int `json:"output_tokens"`
				Input  int `json:"input_tokens"`
				Read   int `json:"cache_read_input_tokens"`
				Create int `json:"cache_creation_input_tokens"`
			}
		}
		if json.Unmarshal([]byte(data.String()), &e) != nil || (event != "" && event != e.Type) {
			failure = "Malformed provider event."
			return
		}
		event = ""
		data.Reset()
		if e.Type == "ping" {
			continue
		}
		if e.Type == "error" {
			failure = "Provider reported a stream error."
			return
		}
		if (!began && e.Type != "message_start") || (ended && e.Type != "message_stop") {
			return
		}
		if slot >= openDesign {
			if thinking {
				if e.Index != index+offset {
					return
				}
				if e.Type == "content_block_stop" {
					thinking = false
					offset++
				} else if e.Type != "content_block_delta" || e.Delta.Type != "thinking_delta" && e.Delta.Type != "signature_delta" {
					return
				}
				continue
			}
			if e.Type == "content_block_start" && e.Block.Type == "thinking" {
				if item != nil || e.Index != index+offset || hasTool {
					return
				}
				thinking = true
				continue
			}
			e.Index -= offset
		}
		switch e.Type {
		case "message_start":
			if began {
				return
			}
			began = true
			u := e.Message.Usage
			if u.Input < 0 || u.Read < 0 || u.Create < 0 || u.Input > 1<<30 || u.Read > 1<<30 || u.Create > 1<<30 {
				return
			}
			in, cached = u.Input+u.Read+u.Create, u.Read
			if slot == wafer {
				in = u.Input
			}
			if !send("created", obj{"response": obj{"id": id, "status": "in_progress"}}) {
				return
			}
		case "content_block_start":
			if item != nil || e.Index != index {
				return
			}
			kind = e.Block.Type
			itemID = fmt.Sprintf("item_%s_%d", id, index)
			part.Reset()
			switch kind {
			case "text":
				if hasTool {
					return
				}
				item = obj{"id": itemID, "type": "message", "role": "assistant", "content": []obj{}}
				part.WriteString(e.Block.Text)
			case "tool_use":
				fn, ok := tools[e.Block.Name]
				if !ok || !validID.MatchString(e.Block.ID) || callIDs[e.Block.ID] || len(calls) >= 128 ||
					(len(e.Block.Input) > 0 && string(e.Block.Input) != "{}") {
					failure = "Invalid tool call from provider."
					return
				}
				callIDs[e.Block.ID] = true
				callID := e.Block.ID
				if previous[callID] {
					callID = "call_" + itemID
				}
				previous[callID] = true
				item = obj{"id": itemID, "type": "function_call", "call_id": callID, "name": fn.Name, "arguments": ""}
				if fn.Namespace != "" {
					item["namespace"] = fn.Namespace
				}
				hasTool = true
				continue
			default:
				failure = "Unsupported content block from provider."
				return
			}
			if !send("output_item.added", obj{"output_index": index, "item": item}) {
				return
			}
			if part.Len() > 0 && !send("output_text.delta", obj{"item_id": itemID, "output_index": index, "content_index": 0, "delta": part.String()}) {
				return
			}
		case "content_block_delta":
			if item == nil || e.Index != index {
				return
			}
			if kind == "tool_use" && e.Delta.Type == "input_json_delta" {
				callBytes += len(e.Delta.JSON)
				if callBytes > 4<<20 {
					failure = "Provider tool arguments exceeded the size limit."
					return
				}
				part.WriteString(e.Delta.JSON)
				continue
			}
			if kind != "text" || e.Delta.Type != "text_delta" || part.Len()+len(e.Delta.Text) > 4<<20 {
				failure = "Invalid or oversized content delta from provider."
				return
			}
			part.WriteString(e.Delta.Text)
			if !send("output_text.delta", obj{"item_id": itemID, "output_index": index, "content_index": 0, "delta": e.Delta.Text}) {
				return
			}
		case "content_block_stop":
			if item == nil || e.Index != index {
				return
			}
			if kind == "text" {
				item["content"] = []obj{{"type": "output_text", "text": part.String()}}
			} else {
				if part.Len() == 0 {
					if slot >= openDesign {
						return
					}
					part.WriteString("{}")
				}
				if !json.Valid([]byte(part.String())) || !strings.HasPrefix(strings.TrimSpace(part.String()), "{") {
					failure = "Invalid tool arguments from provider."
					return
				}
				item["arguments"] = part.String()
			}
			if kind == "tool_use" {
				calls = append(calls, item)
			} else {
				item["status"] = "completed"
				if !send("output_item.done", obj{"output_index": index, "item": item}) {
					return
				}
			}
			index++
			item = nil
		case "message_delta":
			limited = !hasTool && e.Delta.Stop == "max_tokens"
			// A Responses provider can exhaust its budget on private reasoning.
			if item != nil || index == 0 && !(limited && (slot == zai || slot == kimi)) {
				return
			}
			if (hasTool && e.Delta.Stop != "tool_use") || (!hasTool && !limited && e.Delta.Stop != "end_turn") {
				failure = "Unexpected stop reason from provider."
				return
			}
			out = e.Usage.Output
			if slot >= openDesign && e.Usage.Input > 0 && e.Usage.Input <= 1<<30 && e.Usage.Read >= 0 && e.Usage.Read <= 1<<30 && e.Usage.Create >= 0 && e.Usage.Create <= 1<<30 {
				in, cached = e.Usage.Input+e.Usage.Read+e.Usage.Create, e.Usage.Read
				if slot == wafer {
					in = e.Usage.Input
				}
			}
			if cached > in {
				return
			}
			ended = true
		case "message_stop":
			if !ended {
				return
			}
			for i, call := range calls {
				pos := index - len(calls) + i
				args := call["arguments"]
				call["arguments"] = ""
				if !send("output_item.added", obj{"output_index": pos, "item": call}) ||
					!send("function_call_arguments.delta", obj{"item_id": call["id"], "output_index": pos, "delta": args}) {
					return
				}
				call["status"], call["arguments"] = "completed", args
				if !send("output_item.done", obj{"output_index": pos, "item": call}) {
					return
				}
			}
			resp := obj{"id": id, "status": "completed"}
			if in > 0 && out > 0 && out <= 1<<30 {
				resp["usage"] = obj{"input_tokens": in, "output_tokens": out, "total_tokens": in + out,
					"input_tokens_details": obj{"cached_tokens": cached}}
			}
			if limited {
				resp["status"] = "incomplete"
				resp["incomplete_details"] = obj{"reason": "max_output_tokens"}
				complete = send("incomplete", obj{"response": resp})
			} else {
				complete = send("completed", obj{"response": resp})
			}
			return
		default:
			failure = "Unsupported provider event."
			return
		}
	}
	failure = "Incomplete provider stream."
}
