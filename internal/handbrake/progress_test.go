package handbrake

import (
	"reflect"
	"testing"
)

func TestProgressWriter(t *testing.T) {
	var got []Progress
	writer := NewProgressWriter(func(progress Progress) {
		got = append(got, progress)
	})
	chunks := []string{
		"Version: {}\nPro",
		"gress: {\n\"State\":\"WORKING\",\"Working\":{\"ETASeconds\":12,",
		"\"Pass\":1,\"PassCount\":2,\"Progress\":0.25,\"Rate\":16.8,\"RateAvg\":26.9}}\n",
		"noise\nProgress: {\"State\":\"WORKDONE\",\"WorkDone\":{\"Error\":0}}\n",
	}
	for _, chunk := range chunks {
		written, err := writer.Write([]byte(chunk))
		if err != nil || written != len(chunk) {
			t.Fatalf("Write() = %d, %v", written, err)
		}
	}
	rate, average := 16.8, 26.9
	want := []Progress{
		{State: "WORKING", Fraction: 0.25, ETASeconds: 12, Pass: 1, PassCount: 2, Rate: &rate, RateAvg: &average},
		{State: "WORKDONE"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("progress = %#v, want %#v", got, want)
	}
}

func TestProgressWriterDistinguishesMissingAndZeroFPS(t *testing.T) {
	var got []Progress
	writer := NewProgressWriter(func(progress Progress) { got = append(got, progress) })
	_, _ = writer.Write([]byte("Progress: {\"State\":\"WORKING\",\"Working\":{\"Progress\":0.5}}\n" +
		"Progress: {\"State\":\"WORKING\",\"Working\":{\"Progress\":0.5,\"Rate\":0,\"RateAvg\":0}}\n"))
	if len(got) != 2 || got[0].Rate != nil || got[0].RateAvg != nil ||
		got[1].Rate == nil || *got[1].Rate != 0 || got[1].RateAvg == nil || *got[1].RateAvg != 0 {
		t.Fatalf("progress = %#v", got)
	}
}

func TestProgressWriterIgnoresMalformedData(t *testing.T) {
	called := false
	writer := NewProgressWriter(func(Progress) { called = true })
	_, _ = writer.Write([]byte("Progress: {not json}\n"))
	_, _ = writer.Write([]byte("ordinary output\n"))
	if called {
		t.Fatal("malformed progress invoked callback")
	}
}

func TestCompleteJSONObjectHandlesStrings(t *testing.T) {
	data := []byte(`{"message":"brace } and quote \"","nested":{"ok":true}} trailing`)
	end, ok := completeJSONObject(data, 0)
	if !ok || string(data[:end]) != `{"message":"brace } and quote \"","nested":{"ok":true}}` {
		t.Fatalf("completeJSONObject() = %d, %v", end, ok)
	}
}
