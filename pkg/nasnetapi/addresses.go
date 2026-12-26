package nasnetapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// AddressesURL is where the list comes from, without the query that has the ID.
const AddressesURL = "https://" + Host + addressesPath

const (
	addressesPath = "/v1/countries/ir/ips"
	// What networks in Iran really announce. The default, "all", also has blocks
	// rented out abroad, which would then skip the VPN.
	addressSource = "bgp"

	pageSize = 1000
	maxPages = 50
	// A page is about 23 KB.
	maxPage = 1 << 20

	// The MikroTik panel's own: 5, 10 and 15 seconds between four tries.
	pageTries = 4
	pagePause = 5 * time.Second
)

// ErrBadReply is an answer that isn't the list, or not all of it.
var ErrBadReply = errors.New("nasnet api: not a usable list")

type addressPage struct {
	Country   string   `json:"country"`
	Source    string   `json:"source"`
	Total     int      `json:"total"`
	Offset    int      `json:"offset"`
	UpdatedAt string   `json:"updated_at"`
	Prefixes  []string `json:"prefixes"`
}

// Addresses returns the whole list of Iranian IPv4 ranges, or an error: never a
// part of it. The API needs no version of anything.
func (c *Client) Addresses(ctx context.Context, deviceID string) ([]string, error) {
	if deviceID == "" {
		return nil, errNoID
	}
	var first addressPage
	var out []string
	seen := map[string]bool{}
	for page := 0; page == 0 || len(out) < first.Total; page++ {
		p, err := c.addressPage(ctx, deviceID, len(out))
		if err != nil {
			return nil, err
		}
		if page == 0 {
			first = p
		}
		switch want := min(pageSize, first.Total-len(out)); {
		case !strings.EqualFold(p.Country, "ir") || p.Source != addressSource:
			return nil, fmt.Errorf("%w: it is another one", ErrBadReply)
		case p.Total < 1 || p.Total > pageSize*maxPages:
			return nil, fmt.Errorf("%w: %d ranges in all", ErrBadReply, p.Total)
		case p.Total != first.Total || p.UpdatedAt != first.UpdatedAt:
			return nil, fmt.Errorf("%w: it changed between two pages", ErrBadReply)
		case p.Offset != len(out) || len(p.Prefixes) != want:
			return nil, fmt.Errorf("%w: page %d has %d ranges from %d on, not %d from %d on",
				ErrBadReply, page+1, len(p.Prefixes), p.Offset, want, len(out))
		}
		for _, a := range p.Prefixes {
			if seen[a] {
				return nil, fmt.Errorf("%w: page %d repeats an address", ErrBadReply, page+1)
			}
			seen[a] = true
		}
		out = append(out, p.Prefixes...)
	}
	return out, nil
}

func (c *Client) addressPage(ctx context.Context, deviceID string, offset int) (addressPage, error) {
	for try := 1; ; try++ {
		p, err := c.askAddressPage(ctx, deviceID, offset)
		if err == nil || try == pageTries || !mayPass(err) {
			return p, err
		}
		select {
		case <-ctx.Done():
			return p, err
		case <-time.After(time.Duration(try) * c.pagePause):
		}
	}
}

// mayPass says whether seconds later could be better. A refusal stays one.
func mayPass(err error) bool {
	var refused *APIError
	if errors.As(err, &refused) {
		return refused.Status >= http.StatusInternalServerError
	}
	return !errors.Is(err, ErrBadReply)
}

func (c *Client) askAddressPage(ctx context.Context, deviceID string, offset int) (addressPage, error) {
	q := url.Values{"format": {"json"}, "limit": {strconv.Itoa(pageSize)},
		"offset": {strconv.Itoa(offset)}, "source": {addressSource}, "user_id": {deviceID}}
	var p addressPage
	body, err := c.get(ctx, addressesPath, q, deviceID, maxPage)
	if err != nil {
		return p, err
	}
	if json.Unmarshal(body, &p) != nil {
		// The decoder's own error can quote the reply.
		return p, fmt.Errorf("%w: unreadable", ErrBadReply)
	}
	return p, nil
}
