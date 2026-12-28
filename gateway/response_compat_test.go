package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMultilineAndLimitedResponses(t *testing.T) {
	stream := strings.Replace(textStream, `"type":"message_start",`, "\"type\":\"message_start\",\r\ndata: ", 1)
	for _, reason := range []string{"end_turn", "max_tokens"} {
		w := httptest.NewRecorder()
		respondSSE(w, strings.NewReader(strings.Replace(stream, "end_turn", reason, 1)), nil)
		body := w.Body.String()
		if strings.Contains(body, "response.failed") || strings.Contains(body, "response.completed") != (reason == "end_turn") ||
			strings.Contains(body, "response.incomplete") != (reason == "max_tokens") ||
			strings.Contains(body, "max_output_tokens") != (reason == "max_tokens") {
			t.Errorf("incorrect terminal event for %s", reason)
		}
	}
	var req responseRequest
	if json.Unmarshal([]byte("{"+prompt+"}"), &req) != nil {
		t.Fatal("invalid fixture")
	}
	if body, _ := req.messages(); body["max_tokens"].(int) <= 4096 {
		t.Error("low implicit limit")
	}
	req.Max = 23000
	if body, _ := req.messages(); body["max_tokens"] != req.Max {
		t.Error("ignored explicit limit")
	}
}

func TestRepeatedToolIDs(t *testing.T) {
	call := `{"type":"function_call","call_id":"c","name":"exec_command","arguments":"{}"}`
	result := `{"type":"function_call_output","call_id":"c","output":"ok"}`
	for _, pair := range []string{call + "," + result, call + "," + call + "," + result} {
		var req responseRequest
		raw := `{"tools":[{"type":"function","name":"exec_command","parameters":{}}],` + prompt[:len(prompt)-1] +
			"," + call + "," + result + "," + pair + "]}"
		if json.Unmarshal([]byte(raw), &req) != nil {
			t.Fatal("invalid fixture")
		}
		body, _ := req.messages()
		if pair != call+","+result {
			if body != nil {
				t.Fatal("ambiguous pending tool accepted")
			}
			continue
		}
		if body == nil {
			t.Fatal("provider reused a completed call ID")
		}
		m := body["messages"].([]obj)
		first := m[1]["content"].([]obj)[0]["id"]
		next := m[3]["content"].([]obj)[0]["id"]
		if first == next || m[4]["content"].([]obj)[0]["tool_use_id"] != next {
			t.Fatal("ambiguous pairing")
		}
	}
}
