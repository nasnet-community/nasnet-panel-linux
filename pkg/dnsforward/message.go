package dnsforward

import (
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"net/netip"
	"strings"

	"golang.org/x/net/dns/dnsmessage"
)

const (
	headerLen = 12
	maxLen    = 65535
	plainLen  = 512 // what fits without EDNS

	flagTruncated = 0x02 // third byte
)

var errMessage = errors.New("not a DNS message")

// questionEnd is where the first question stops, 0 for a broken message.
func questionEnd(m []byte) int {
	if len(m) < headerLen || binary.BigEndian.Uint16(m[4:]) != 1 {
		return 0
	}
	i := headerLen
	for i < len(m) {
		n := int(m[i])
		if n == 0 {
			if i+5 <= len(m) {
				return i + 5
			}
			return 0
		}
		if n > 63 {
			return 0
		}
		i += n + 1
	}
	return 0
}

// answers reports whether r is the answer to q: same ID, same question.
func answers(q, r []byte) bool {
	n := questionEnd(q)
	return n > 0 && len(r) >= n && r[2]&0x80 != 0 &&
		bytes.Equal(q[:2], r[:2]) && binary.BigEndian.Uint16(r[4:]) == 1 &&
		bytes.EqualFold(q[headerLen:n], r[headerLen:n])
}

func rcode(m []byte) dnsmessage.RCode { return dnsmessage.RCode(m[3] & 0x0f) }

func truncated(m []byte) bool { return m[2]&flagTruncated != 0 }

func withID(m []byte, id [2]byte) []byte {
	out := bytes.Clone(m)
	out[0], out[1] = id[0], id[1]
	return out
}

func randomID() (id [2]byte) {
	_, _ = rand.Read(id[:])
	return id
}

// bare is the head and the question alone, as an answer with this code.
func bare(q []byte, code dnsmessage.RCode, cut bool) []byte {
	n := questionEnd(q)
	if n == 0 {
		return nil
	}
	out := bytes.Clone(q[:n])
	out[2] = 0x80 | q[2]&0x79 // an answer; keep the opcode and "recursion desired"
	if cut {
		out[2] |= flagTruncated
	}
	out[3] = 0x80 | byte(code)
	for i := 6; i < headerLen; i++ {
		out[i] = 0
	}
	return out
}

// udpLimit is how much the asking side takes in one packet.
func udpLimit(q []byte) int {
	var p dnsmessage.Parser
	if _, err := p.Start(q); err != nil || p.SkipAllQuestions() != nil ||
		p.SkipAllAnswers() != nil || p.SkipAllAuthorities() != nil {
		return plainLen
	}
	for {
		h, err := p.AdditionalHeader()
		if err != nil {
			return plainLen
		}
		if h.Type == dnsmessage.TypeOPT {
			return max(int(h.Class), plainLen)
		}
		if p.SkipAdditional() != nil {
			return plainLen
		}
	}
}

// question builds a query of our own.
func question(name string, t dnsmessage.Type) ([]byte, error) {
	n, err := dnsmessage.NewName(strings.TrimSuffix(name, ".") + ".")
	if err != nil {
		return nil, fmt.Errorf("name %q: %w", name, err)
	}
	id := randomID()
	m := dnsmessage.Message{
		Header:    dnsmessage.Header{ID: binary.BigEndian.Uint16(id[:]), RecursionDesired: true},
		Questions: []dnsmessage.Question{{Name: n, Type: t, Class: dnsmessage.ClassINET}},
	}
	return m.Pack()
}

func addresses(m []byte) ([]netip.Addr, error) {
	var msg dnsmessage.Message
	if err := msg.Unpack(m); err != nil {
		return nil, err
	}
	var out []netip.Addr
	for _, r := range msg.Answers {
		if a, ok := r.Body.(*dnsmessage.AResource); ok {
			out = append(out, netip.AddrFrom4(a.A))
		}
	}
	return out, nil
}
