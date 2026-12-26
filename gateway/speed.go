package main

import (
	"bytes"
	"encoding/json"
	"time"
)

// Last reliable completed stream for the current model. No sample is serialized in the session registry.
type speed struct {
	Tokens int
	TPS    float64
}

// Observe the Messages SSE envelope after forwarding each chunk.
// Buffer at most one bounded event, never the full response.
type streamMeter struct {
	partial, data           []byte
	cr, migration, began    bool
	event                   string
	start, first, last, end time.Time
	tokens                  int
	stopped, invalid        bool
}

func (m *streamMeter) read(chunk []byte, now time.Time) {
	limit := 8192
	if m.migration {
		limit = 1 << 20
	}
	for len(chunk) > 0 && !m.invalid {
		if m.cr {
			m.cr = false
			if chunk[0] == '\n' {
				chunk = chunk[1:]
				continue
			}
		}
		n := bytes.IndexAny(chunk, "\r\n")
		if n < 0 {
			n = len(chunk)
		}
		if len(m.partial)+n+len(m.data) > limit {
			m.invalid = true
			return
		}
		m.partial = append(m.partial, chunk[:n]...)
		if n == len(chunk) {
			return
		}
		m.cr = chunk[n] == '\r'
		chunk = chunk[n+1:]
		line := m.partial
		m.partial = m.partial[:0]
		if !m.began {
			m.began = true
			line = bytes.TrimPrefix(line, []byte("\xef\xbb\xbf"))
		}
		if len(line) == 0 {
			if len(m.data) > 0 {
				m.dispatch(m.data, now)
			}
			m.event = ""
			m.data = m.data[:0]
		} else if name, ok := bytes.CutPrefix(line, []byte("event:")); ok {
			m.event = string(bytes.TrimPrefix(name, []byte(" ")))
		} else if data, ok := bytes.CutPrefix(line, []byte("data:")); ok {
			m.data = append(m.data, bytes.TrimPrefix(data, []byte(" "))...)
			m.data = append(m.data, '\n')
		}
	}
}

func (m *streamMeter) dispatch(data []byte, now time.Time) {
	if m.migration || m.event == "" {
		var event struct{ Type string }
		if json.Unmarshal(data, &event) != nil || event.Type == "" || (m.event != "" && event.Type != m.event) {
			m.invalid = true
			return
		}
		m.event = event.Type
		if m.migration {
			if m.event == "ping" {
				return
			}
			m.invalid = m.event == "error"
			m.stopped = m.event == "message_stop"
			return
		}
	}
	switch m.event {
	case "message_start":
		if !m.start.IsZero() {
			m.invalid = true
			return
		}
		m.start = now
	case "content_block_delta":
		if m.first.IsZero() {
			m.first = now
		}
		m.last = now
	case "message_delta":
		var v struct {
			Usage struct {
				Output int `json:"output_tokens"`
			}
		}
		if json.Unmarshal(data, &v) != nil || v.Usage.Output <= 0 {
			m.invalid = true
			return
		}
		m.tokens = v.Usage.Output
		m.end = now
	case "message_stop":
		m.stopped = true
	case "error":
		m.invalid = true
	}
}

func (m *streamMeter) result() speed {
	// Ignore short or coalesced bursts. Use the provider's cumulative output count.
	if m.invalid || !m.stopped || m.start.IsZero() || m.tokens <= 0 || m.first.Before(m.start) || m.last.Sub(m.first) < 250*time.Millisecond || m.end.Before(m.last) {
		return speed{}
	}
	return speed{Tokens: m.tokens, TPS: float64(m.tokens) / m.end.Sub(m.start).Seconds()}
}
