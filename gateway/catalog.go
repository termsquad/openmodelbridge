package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strings"
	"time"
)

type catalogModel struct {
	Streaming, SupportsStreaming *bool
	Parameters                   []string `json:"supported_parameters"`
	Context                      int      `json:"context_length"`
	Window                       int      `json:"context_window"`
	Output                       int      `json:"max_output_tokens"`
	Top                          struct {
		Output int `json:"max_completion_tokens"`
	} `json:"top_provider"`
	Limit        struct{ Context, Output int }
	Capabilities struct {
		Tools     struct{ Supported *bool }
		Reasoning struct {
			Supported *bool
			Effort    []string
		}
	}
	Effort struct {
		Levels  []string `json:"supported_levels"`
		Default string   `json:"default_level"`
	}
	Wafer struct {
		Context      int `json:"context_length"`
		Output       int `json:"max_output_tokens"`
		Capabilities struct {
			Tools, Reasoning bool
			Messages         struct {
				Supported, Streaming, Tools bool
				ToolStreaming               bool `json:"tool_streaming"`
			}
			Effort struct {
				Efforts []string
				Default string
			} `json:"reasoning_effort"`
		}
	}
	ID, Type, Name, Kind string
	Features, Aliases    []string
	Endpoints            []string `json:"supported_endpoints"`
	Tools                *bool
	SupportsTools        *bool  `json:"supports_tools"`
	SupportsToolsCamel   *bool  `json:"supportsTools"`
	Usage                string `json:"usage_identifier"`
	UsageCamel           string `json:"usageIdentifier"`
}

// Only accept IDs supplied by the selected provider. A missing tools flag is
// normal on Messages-only catalogs. An explicit negative takes precedence.
func (m catalogModel) models(slot int) []string {
	if (m.Tools != nil && !*m.Tools) || (m.SupportsTools != nil && !*m.SupportsTools) ||
		(m.SupportsToolsCamel != nil && !*m.SupportsToolsCamel) {
		return nil
	}
	switch slot {
	case cheaper:
		if m.Type == "text" && slices.Contains(m.Features, "tool-use") && slices.Contains(m.Endpoints, "/v1/messages") {
			return []string{m.ID}
		}
	case commandCode:
		if slices.Contains(m.Endpoints, "/messages") || slices.Contains(m.Endpoints, "/v1/messages") {
			return []string{m.ID}
		}
	case routerPlus:
		// Anthropic-Version requests the chat-only shape on RouterPlus.
		if m.Type == "model" {
			return []string{m.ID}
		}
	case fireworks:
		usage := m.Usage
		if usage == "" {
			usage = m.UsageCamel
		}
		if strings.EqualFold(m.Kind, "router") {
			if path.Base(usage) == "auto" || m.ID == "auto" || m.Name == "auto" {
				return []string{"auto"}
			}
			return []string{usage}
		}
		id := m.Name
		if id == "" {
			id = m.ID
		}
		ids := []string{id}
		if strings.Contains(usage, "/routers/") {
			ids = append(ids, usage)
		}
		return append(ids, m.Aliases...)
	}
	return nil
}

func (s *gateway) catalog(slot int, key string, p *provider) []string {
	return s.catalogAt(slot, key, p, s.origins[slot])
}

func (s *gateway) catalogAt(slot int, key string, p *provider, origin string) []string {
	if rows := staticCatalog(slot, p); rows != nil {
		return rows
	}
	endpoint := origin + "/v1/models"
	switch {
	case slot == openRouter:
		endpoint += "/user"
	case slot == deepseek:
		endpoint = strings.TrimSuffix(origin, "/anthropic") + "/models"
	case slot == mimo:
		endpoint = strings.TrimSuffix(origin, "/anthropic") + "/v1/models"
	case slot >= len(codes):
		endpoint = origin + "/models"
	}
	switch slot {
	case cheaper:
		endpoint += "?type=text&streaming=true"
	case fireworks:
		endpoint = strings.TrimSuffix(s.origins[slot], "/inference") + "/v1/serverless/models?use_cases=coding"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	// nil means failure. A complete, empty catalog revokes the old entries.
	rows := []string{}
	seen := map[string]bool{}
	next := endpoint
	for page := 0; page < 32; page++ {
		req, err := http.NewRequestWithContext(ctx, "GET", next, nil)
		if err != nil {
			return nil
		}
		auth(req, slot, key)
		if slot == openCode {
			req.Header.Set("User-Agent", "OpenModelBridge/1.0")
		}
		req.Header.Set("Accept", "application/json")
		if slot == routerPlus {
			req.Header.Set("Anthropic-Version", "2023-06-01")
		}
		res, err := s.request(slot, req)
		if err != nil {
			return nil
		}
		if (res.StatusCode == 404 || res.StatusCode == 405 || res.StatusCode == 501) && (slot >= len(codes) || slot == openDesign || slot == stepfun) && p.Updated.IsZero() {
			res.Body.Close()
			p.Manual = true
			if slot == stepfun {
				return staticCatalog(slot, p)
			}
			p.Confirm = true
			if p.Selected == nil {
				return []string{}
			}
			return p.Selected
		}
		var c struct {
			Data          []catalogModel
			NextPageToken string
			Next          string `json:"next_page_token"`
		}
		raw, readErr := io.ReadAll(io.LimitReader(res.Body, (4<<20)+1))
		res.Body.Close()
		if res.StatusCode != 200 || readErr != nil || len(raw) > 4<<20 || json.Unmarshal(raw, &c) != nil || c.Data == nil {
			return nil
		}
		if slot >= openDesign {
			if c.NextPageToken != "" || c.Next != "" {
				return nil
			}
			return accountCatalog(slot, p, c.Data)
		}
		for _, model := range c.Data {
			for _, id := range model.models(slot) {
				if validID.MatchString(id) && !seen[id] {
					rows = append(rows, id)
					seen[id] = true
				}
			}
		}
		token := c.NextPageToken
		if token == "" {
			token = c.Next
		}
		if slot != fireworks || token == "" {
			// Nexus also serves Auto when the catalog lists only individual models.
			if slot == fireworks && len(rows) > 0 && !seen["auto"] {
				rows = append([]string{"auto"}, rows...)
			}
			return rows
		}
		next = endpoint + "&pageToken=" + url.QueryEscape(token)
	}
	return nil
}
