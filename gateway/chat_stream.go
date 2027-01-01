package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
)

type chatCall struct {
	Index    int
	ID, Type string
	Function struct{ Name, Arguments string }
}
type chatDelta struct {
	Role, Content    string
	Reasoning        string     `json:"reasoning_content"`
	GeneralReasoning string     `json:"reasoning"`
	Calls            []chatCall `json:"tool_calls"`
}

func (d chatDelta) reasoning() string {
	if d.Reasoning != "" {
		return d.Reasoning
	}
	return d.GeneralReasoning
}

type chatChunk struct {
	ID      string
	Error   json.RawMessage
	Choices []struct {
		Index          int
		Delta, Message chatDelta
		Finish         string `json:"finish_reason"`
	}
	Usage struct {
		Input   int `json:"prompt_tokens"`
		Output  int `json:"completion_tokens"`
		Details struct {
			Cached int `json:"cached_tokens"`
		} `json:"prompt_tokens_details"`
	}
}

type chatResult struct {
	calls                 []chatCall
	ids                   map[string]bool
	bytes                 int
	stop                  string
	input, output, cached int
}

func (r *chatResult) add(c chatChunk, names map[string]bool) bool {
	if c.Error != nil || len(c.Choices) > 1 {
		return false
	}
	if u := c.Usage; u.Input != 0 || u.Output != 0 || u.Details.Cached != 0 {
		if u.Input < 0 || u.Output < 0 || u.Details.Cached < 0 || u.Details.Cached > u.Input || u.Input > 1<<30 || u.Output > 1<<30 {
			return false
		}
		r.input, r.output, r.cached = u.Input, u.Output, u.Details.Cached
	}
	if len(c.Choices) == 0 {
		return true
	}
	choice := c.Choices[0]
	if r.stop != "" || choice.Index != 0 {
		return false
	}
	delta := choice.Delta
	if delta.Role != "" && delta.Role != "assistant" || len(r.calls) > 0 && delta.Content != "" {
		return false
	}
	for _, call := range delta.Calls {
		i := call.Index
		if i < 0 || i > len(r.calls) || i >= 128 {
			return false
		}
		if i == len(r.calls) {
			if call.Type != "function" || !validID.MatchString(call.ID) || r.ids[call.ID] || !names[call.Function.Name] {
				return false
			}
			r.ids[call.ID] = true
			r.calls = append(r.calls, call)
		} else {
			prev := &r.calls[i]
			if call.ID != "" && prev.ID != call.ID || call.Function.Name != "" && prev.Function.Name != call.Function.Name || call.Type != "" && call.Type != "function" {
				return false
			}
			prev.Function.Arguments += call.Function.Arguments
		}
		r.bytes += len(call.Function.Arguments)
		if r.bytes > 4<<20 {
			return false
		}
	}
	switch choice.Finish {
	case "":
		return true
	case "stop":
		r.stop = "end_turn"
	case "length":
		r.stop = "max_tokens"
	case "tool_calls":
		r.stop = "tool_use"
	default:
		return false
	}
	return (r.stop == "tool_use") == (len(r.calls) > 0)
}

func (r *chatResult) complete() bool {
	if r.stop == "" {
		return false
	}
	for _, call := range r.calls {
		if !json.Valid([]byte(call.Function.Arguments)) || !strings.HasPrefix(strings.TrimSpace(call.Function.Arguments), "{") {
			return false
		}
	}
	return true
}

func (r *chatResult) usage() obj {
	return obj{"input_tokens": r.input - r.cached, "cache_read_input_tokens": r.cached, "cache_creation_input_tokens": 0, "output_tokens": r.output}
}

func chatJSON(src io.Reader, model string, names map[string]bool) []byte {
	data, err := io.ReadAll(io.LimitReader(src, (8<<20)+1))
	var c chatChunk
	if err != nil || len(data) > 8<<20 || json.Unmarshal(data, &c) != nil || len(c.Choices) != 1 {
		return nil
	}
	delta := c.Choices[0].Message
	for i := range delta.Calls {
		delta.Calls[i].Index = i
	}
	c.Choices[0].Delta = delta
	r := chatResult{ids: map[string]bool{}}
	if !r.add(c, names) || !r.complete() {
		return nil
	}
	var content []obj
	if reasoning := delta.reasoning(); reasoning != "" {
		content = append(content, obj{"type": "thinking", "thinking": reasoning})
	}
	if delta.Content != "" {
		content = append(content, obj{"type": "text", "text": delta.Content})
	}
	for _, call := range r.calls {
		content = append(content, obj{"type": "tool_use", "id": call.ID, "name": call.Function.Name, "input": json.RawMessage(call.Function.Arguments)})
	}
	if len(content) == 0 {
		return nil
	}
	out, _ := json.Marshal(obj{"type": "message", "role": "assistant", "id": c.ID, "model": model, "content": content, "usage": r.usage(), "stop_reason": r.stop})
	return out
}

// Keep text live and withhold the entire tool group until the final stop and
// all argument objects are valid. A failed stream never releases a tool.
func chatToMessages(dst io.Writer, src io.Reader, model string, names map[string]bool, fromResponses bool) {
	emit := func(kind string, fields obj) bool {
		fields["type"] = kind
		b, err := json.Marshal(fields)
		if err != nil {
			return false
		}
		_, err = fmt.Fprintf(dst, "event: %s\ndata: %s\n\n", kind, b)
		return err == nil
	}
	r := chatResult{ids: map[string]bool{}}
	scan := bufio.NewScanner(src)
	scan.Buffer(nil, 1<<20)
	started, done := false, false
	index := 0
	kind := ""
	closeBlock := func() bool {
		if kind == "" {
			return true
		}
		if !emit("content_block_stop", obj{"index": index}) {
			return false
		}
		index++
		kind = ""
		return true
	}
	block := func(next, value string) bool {
		if value == "" {
			return true
		}
		if kind != next {
			if !closeBlock() {
				return false
			}
			kind = next
			if !emit("content_block_start", obj{"index": index, "content_block": obj{"type": kind, kind: ""}}) {
				return false
			}
		}
		return emit("content_block_delta", obj{"index": index, "delta": obj{"type": kind + "_delta", kind: value}})
	}
	defer func() {
		if !done {
			emit("error", obj{"error": obj{"type": "api_error", "message": "Invalid or incomplete provider stream."}})
		}
	}()
	for scan.Scan() {
		line := scan.Text()
		if line == "" || strings.HasPrefix(line, ":") {
			continue
		}
		if !strings.HasPrefix(line, "data:") {
			return
		}
		value := strings.TrimSpace(line[5:])
		if value == "[DONE]" {
			if !started || !r.complete() || !closeBlock() || index == 0 && len(r.calls) == 0 && !(fromResponses && r.stop == "max_tokens") {
				return
			}
			for _, call := range r.calls {
				if !emit("content_block_start", obj{"index": index, "content_block": obj{"type": "tool_use", "id": call.ID, "name": call.Function.Name, "input": obj{}}}) ||
					!emit("content_block_delta", obj{"index": index, "delta": obj{"type": "input_json_delta", "partial_json": call.Function.Arguments}}) ||
					!emit("content_block_stop", obj{"index": index}) {
					return
				}
				index++
			}
			if !emit("message_delta", obj{"delta": obj{"stop_reason": r.stop}, "usage": r.usage()}) {
				return
			}
			done = emit("message_stop", obj{})
			return
		}
		var c chatChunk
		if json.Unmarshal([]byte(value), &c) != nil || !r.add(c, names) {
			return
		}
		if len(c.Choices) == 0 {
			continue
		}
		if !started {
			if !emit("message_start", obj{"message": obj{"id": c.ID, "type": "message", "role": "assistant", "model": model, "content": []obj{}, "usage": r.usage()}}) {
				return
			}
			started = true
		}
		d := c.Choices[0].Delta
		if !block("thinking", d.reasoning()) || !block("text", d.Content) {
			return
		}
	}
}

func chatReader(src io.Reader, model string, names map[string]bool, fromResponses bool) io.ReadCloser {
	reader, writer := io.Pipe()
	go func() { defer writer.Close(); chatToMessages(writer, src, model, names, fromResponses) }()
	return reader
}

func chatResponse(w http.ResponseWriter, res *http.Response, model string, names map[string]bool) bool {
	if strings.Split(res.Header.Get("Content-Type"), ";")[0] == "application/json" {
		data := chatJSON(res.Body, model, names)
		if data == nil {
			reject(w, 502)
			return false
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write(data)
		return false
	}
	res.Body = chatReader(res.Body, model, names, false)
	return true
}
