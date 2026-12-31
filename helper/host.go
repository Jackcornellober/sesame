package main

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"time"
)

const (
	maxReply   = 1 << 20  // Chrome drops the connection above this
	maxRequest = 64 << 20 // Chrome's own limit
)

type opError struct{ code, msg string }

func (e *opError) Error() string { return e.msg }

func fail(code, msg string) error { return &opError{code, msg} }

type reply map[string]any

func readFrame(r io.Reader) ([]byte, error) {
	var n uint32
	if err := binary.Read(r, binary.LittleEndian, &n); err != nil {
		return nil, err
	}
	if n > maxRequest {
		return nil, errors.New("message too large")
	}
	b := make([]byte, n)
	_, err := io.ReadFull(r, b)
	return b, err
}

func writeFrame(w io.Writer, b []byte) error {
	_, err := w.Write(append(binary.LittleEndian.AppendUint32(nil, uint32(len(b))), b...))
	return err
}

// serve answers requests one at a time until Chrome closes the pipe.
func serve(s store, in io.Reader, out io.Writer) error {
	r := bufio.NewReader(in)
	for {
		req, err := readFrame(r)
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		if err := writeFrame(out, answer(s, req)); err != nil {
			return err
		}
	}
}

func answer(s store, req []byte) []byte {
	var head struct {
		ID json.RawMessage `json:"id"`
		Op string          `json:"op"`
	}
	var res reply
	err := json.Unmarshal(req, &head)
	if err != nil {
		err = fail("bad_request", "That request wasn't valid JSON.")
	} else {
		res, err = run(s, head.Op, req)
	}
	b := encode(head.ID, res, err)
	if len(b) > maxReply {
		b = encode(head.ID, nil, fail("io", "There are too many saved logins to send in one go."))
	}
	return b
}

func encode(id json.RawMessage, res reply, err error) []byte {
	if err != nil {
		var oe *opError
		if !errors.As(err, &oe) {
			oe = &opError{"io", "Sesame couldn't read or write its files: " + err.Error()}
		}
		res = reply{"ok": false, "error": oe.code, "message": oe.msg}
	} else {
		res["ok"] = true
	}
	res["id"] = id // nil becomes null
	b, _ := json.Marshal(res)
	return b
}

func run(s store, op string, raw []byte) (res reply, err error) {
	// One bad request must not take the connection down. The panic text is dropped, as it could hold request data.
	defer func() {
		if recover() != nil {
			res, err = nil, fail("io", "Something went wrong inside Sesame. Nothing was changed.")
		}
	}()
	// "id" is the message number, so an item's id travels as "itemId".
	var q struct {
		ItemID     string       `json:"itemId"`
		Site       string       `json:"site"`
		Username   string       `json:"username"`
		Password   string       `json:"password"`
		Passphrase string       `json:"passphrase"`
		Data       []byte       `json:"data"` // base64
		IDs        []string     `json:"ids"`
		At         int64        `json:"at"`
		Item       *change      `json:"item"`
		Items      []importItem `json:"items"`
		Release    string       `json:"release"`
		Sites      []string     `json:"sites"`
	}
	if json.Unmarshal(raw, &q) != nil {
		return nil, fail("bad_request", "A field in that request has the wrong type.")
	}
	switch op {
	case "hello":
		return s.hello()
	case "list":
		return s.list()
	case "put":
		return s.put(q.Item)
	case "delete":
		return s.delete(q.IDs)
	case "secret":
		return s.secret(q.ItemID, q.Site)
	case "totp":
		return s.totp(q.ItemID, q.Site, time.Now())
	case "reveal":
		return s.reveal(q.ItemID)
	case "match":
		return s.match(q.Site, q.Username, q.Password)
	case "used":
		return s.used(q.ItemID, q.At)
	case "import":
		return s.importAll(q.Items)
	case "backup":
		return s.backup(q.Passphrase, time.Now())
	case "update":
		return s.update(q.Release, q.Data)
	case "pin":
		return s.pin(q.Site)
	case "unpin":
		return s.unpin(q.Sites)
	case "pins":
		return s.pins()
	case "chrome":
		return reply{}, restartChrome(s.dir)
	case "restore":
		return s.restore(q.Data, q.Passphrase)
	}
	return nil, fail("unknown_op", "This version of Sesame doesn't know how to do that.")
}
