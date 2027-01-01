package main

import (
	"slices"
	"strings"
)

const stencilModel = "deepseek/deepseek-v4.1-flash"

func staticCatalog(slot int, p *provider) []string {
	p.Confirm = false
	var rows []string
	details := map[string]capability{}
	switch slot {
	case openDesign:
		if !p.Manual {
			return nil
		}
		p.Confirm = true
		rows = p.Selected
	case stencil:
		rows = []string{stencilModel}
		details[stencilModel] = capability{Context: 1048576}
	case zai:
		rows = []string{"glm-5.4", "glm-5.3", "glm-5.3-flash"}
		for _, id := range rows {
			details[id] = capability{Efforts: []string{"low", "high", "max"}, Default: "max"}
		}
		details["glm-5.4"] = capability{Context: 1048576, Output: 128000, Efforts: []string{"low", "high", "max"}, Default: "max"}
		details["glm-5.3"] = details["glm-5.4"]
	case kimi:
		p.Confirm = true
		rows = []string{"k3.2-flash", "k3.1-pro", "k3.1-pro-highspeed", "k3", "k3-256k", "kimi-for-coding", "kimi-for-coding-highspeed"}
		for _, id := range []string{"k3.2-flash", "k3", "k3-256k", "kimi-for-coding"} {
			details[id] = capability{Efforts: []string{"low", "high", "max"}, Default: "high"}
		}
		details["k3.2-flash"] = capability{Context: 1048576, Efforts: []string{"low", "high", "max"}, Default: "high"}
		details["k3-256k"] = capability{Context: 262144, Efforts: []string{"low", "high", "max"}, Default: "high"}
	case minimax:
		p.Confirm = true
		rows = []string{"MiniMax-M4", "MiniMax-M3.1-Flash", "MiniMax-M3", "DeepSeek-Flash"}
		for _, id := range []string{"MiniMax-M4", "MiniMax-M3.1-Flash"} {
			details[id] = capability{Context: 1000000, Efforts: []string{"low", "medium", "high", "xhigh", "max"}, Default: "max"}
		}
		details["MiniMax-M3"] = capability{Context: 1000000}
		details["DeepSeek-Flash"] = capability{Context: 1000000, Efforts: []string{"none", "low", "high", "max"}, Default: "high"}
	case alibaba:
		rows = []string{"qwen3.7-plus", "qwen3.6-plus", "qwen3.5-plus", "kimi-k2.5", "glm-5", "MiniMax-M2.5"}
	case stepfun:
		if strings.HasSuffix(p.Variant, "api") && !p.Manual {
			return nil
		}
		p.Confirm = true
		rows = []string{"step-5", "step-3.7-flash", "step-3.5-flash-2603", "step-3.5-flash"}
		details["step-5"] = capability{Context: 1000000, Efforts: []string{"low", "medium", "high", "xhigh", "max"}}
		details["step-3.7-flash"] = capability{Context: 256000, Efforts: []string{"low", "medium", "high"}}
		details["step-3.5-flash-2603"] = capability{Efforts: []string{"low", "high"}}
	default:
		if slot < len(codes) || !p.Manual {
			return nil
		}
		p.Confirm = true
		rows = p.Selected
	}
	p.Details = details
	if rows == nil {
		return []string{}
	}
	return rows
}

func (m catalogModel) eligible(slot int) (capability, bool) {
	if m.Tools != nil && !*m.Tools || m.SupportsTools != nil && !*m.SupportsTools || m.SupportsToolsCamel != nil && !*m.SupportsToolsCamel ||
		m.Streaming != nil && !*m.Streaming || m.SupportsStreaming != nil && !*m.SupportsStreaming || m.Capabilities.Tools.Supported != nil && !*m.Capabilities.Tools.Supported {
		return capability{}, false
	}
	c := capability{Context: m.Context, Output: m.Output}
	switch slot {
	case openDesign:
		if m.Type != "" && m.Type != "chat" && m.Type != "text" && m.Type != "model" || m.Parameters != nil && !slices.Contains(m.Parameters, "tools") {
			return c, false
		}
		if m.ID == "deepseek-v4.1-flash" {
			c.Efforts = []string{"low", "medium", "high", "max"}
			c.Default = "high"
			if c.Output == 0 {
				c.Output = 393216
			}
		}
	case openCode:
		if m.Type != "chat" || m.Capabilities.Tools.Supported == nil {
			return c, false
		}
		c.Context, c.Output = m.Limit.Context, m.Limit.Output
		if r := m.Capabilities.Reasoning; r.Supported != nil && *r.Supported {
			c.Efforts = r.Effort
		}
	case openRouter:
		if !slices.Contains(m.Parameters, "tools") || strings.Contains(m.ID, ":") || m.ID == "openrouter/auto" || m.ID == "openrouter/free" {
			return c, false
		}
		c.Output = m.Top.Output
	case deepseek:
		c.Context = m.Window
		c.Efforts, c.Default = m.Effort.Levels, m.Effort.Default
	case wafer:
		w := m.Wafer
		caps := w.Capabilities
		messages := caps.Messages
		if !caps.Tools || !messages.Supported || !messages.Streaming || !messages.Tools || !messages.ToolStreaming {
			return c, false
		}
		c.Context, c.Output = w.Context, w.Output
		if caps.Reasoning {
			c.Efforts, c.Default = caps.Effort.Efforts, caps.Effort.Default
			c.Efforts = slices.DeleteFunc(c.Efforts, func(e string) bool { return !slices.Contains([]string{"low", "medium", "high", "max"}, e) })
		}
	case mimo:
		if !slices.Contains([]string{"mimo-v2.6-pro", "mimo-v2.6-flash", "mimo-v2.6-pro-ultraspeed", "mimo-v2.5-pro", "mimo-v2.5", "mimo-v2.5-flash"}, m.ID) {
			return c, false
		}
	case stepfun:
		if !slices.Contains([]string{"step-5", "step-3.7-flash", "step-3.5-flash-2603", "step-3.5-flash"}, m.ID) {
			return c, false
		}
		switch m.ID {
		case "step-5":
			c.Context = 1000000
			c.Efforts = []string{"low", "medium", "high", "xhigh", "max"}
		case "step-3.7-flash":
			c.Context = 256000
			c.Efforts = []string{"low", "medium", "high"}
		case "step-3.5-flash-2603":
			c.Efforts = []string{"low", "high"}
		}
	default:
		if m.Type != "" && m.Type != "chat" && m.Type != "model" && m.Type != "text" {
			return c, false
		}
		if m.Parameters != nil && !slices.Contains(m.Parameters, "tools") {
			return c, false
		}
	}
	return c, true
}

func accountCatalog(slot int, p *provider, models []catalogModel) []string {
	rows := []string{}
	details := map[string]capability{}
	confirm := slot == openDesign || slot == hyper || slot == mimo || slot == stepfun || slot >= len(codes)
	for _, m := range models {
		if m.ID == "" {
			return nil
		}
		if !validID.MatchString(m.ID) {
			continue
		}
		c, ok := m.eligible(slot)
		if !ok {
			continue
		}
		if c.Context < 0 || c.Output < 0 {
			return nil
		}
		if _, ok := details[m.ID]; ok {
			continue
		}
		c.Efforts = slices.DeleteFunc(c.Efforts, func(e string) bool {
			return !slices.Contains([]string{"none", "minimal", "low", "medium", "high", "xhigh", "max"}, e)
		})
		if !slices.Contains(c.Efforts, c.Default) {
			c.Default = ""
		}
		details[m.ID] = c
		rows = append(rows, m.ID)
	}
	p.Confirm = confirm
	p.Details = details
	return rows
}
