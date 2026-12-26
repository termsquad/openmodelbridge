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

func (s *gateway) catalog(slot int, key string) []string {
	endpoint := s.origins[slot] + "/v1/models"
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
		req.Header.Set("Accept", "application/json")
		if slot == routerPlus {
			req.Header.Set("Anthropic-Version", "2023-06-01")
		}
		res, err := s.client.Do(req)
		if err != nil {
			return nil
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
