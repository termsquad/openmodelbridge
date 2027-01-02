package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var hostName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9.-]*[a-zA-Z0-9]$`)
var basePath = regexp.MustCompile(`^(/[a-zA-Z0-9._~-]+)*$`)

func validBase(base string) bool {
	u, err := url.Parse(base)
	if err != nil || len(base) > 1024 || u.User != nil || u.String() != base || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.RawPath != "" || !basePath.MatchString(u.Path) || strings.Contains(u.Path, "/../") || strings.HasSuffix(u.Path, "/..") || strings.Contains(u.Path, "/./") || strings.HasSuffix(u.Path, "/.") || strings.HasSuffix(u.Host, ":") {
		return false
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return false
	}
	if u.Port() != "" {
		port, err := strconv.ParseUint(u.Port(), 10, 16)
		if err != nil || port == 0 || port >= 19000 && port <= 19011 {
			return false
		}
	}
	host := u.Hostname()
	if host == "localhost" {
		return true
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		return ip.Zone() == "" && (ip.IsLoopback() || u.Scheme == "https" && publicIP(ip))
	}
	return u.Scheme == "https" && hostName.MatchString(host) && strings.Contains(host, ".") && !strings.Contains(host, "..")
}

var reserved = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"), netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"), netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"), netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"), netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"), netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("3fff::/20"), netip.MustParsePrefix("64:ff9b::/96"),
	netip.MustParsePrefix("64:ff9b:1::/48"), netip.MustParsePrefix("100::/64"),
}

func publicIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.Is6() && !netip.MustParsePrefix("2000::/3").Contains(ip) {
		return false
	}
	for _, prefix := range reserved {
		if prefix.Contains(ip) {
			return false
		}
	}
	return true
}

// Resolve once per connection and dial the checked literal. TLS still uses
// the configured hostname. Only an explicit loopback target can reach it.
func customDial(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	literal, _ := netip.ParseAddr(host)
	local := host == "localhost" || literal.IsLoopback()
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil, err
	}
	for _, ip := range ips {
		if local && !ip.IsLoopback() || !local && !publicIP(ip) {
			return nil, errors.New("disallowed destination")
		}
	}
	dialer := net.Dialer{Timeout: 8 * time.Second}
	for _, ip := range ips {
		conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		if err == nil {
			return conn, nil
		}
	}
	return nil, errors.New("unavailable destination")
}

func (s *gateway) request(slot int, r *http.Request) (*http.Response, error) {
	if s.agent != nil {
		return s.protectedRequest(slot, r)
	}
	if slot < len(codes) {
		return s.client.Do(r)
	}
	// Keep custom endpoints independent of the pinned local control transport.
	client := s.client
	if _, ok := client.Transport.(*http.Transport); ok {
		client.Transport = &http.Transport{DialContext: customDial, DisableKeepAlives: true, TLSHandshakeTimeout: 8 * time.Second}
	}
	return client.Do(r)
}
