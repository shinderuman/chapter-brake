package naming

import (
	"reflect"
	"strings"
	"testing"

	"chapterbrake/internal/queue"
)

func TestInputBase(t *testing.T) {
	tests := []struct {
		path    string
		want    string
		errText string
	}{
		{"/Volumes/Video/番組.mkv", "番組", ""},
		{"/Volumes/Video/name.with.dots.MKV", "name.with.dots", ""},
		{"/Volumes/Video/no-extension", "", "no extension"},
	}
	for _, tt := range tests {
		t.Run(tt.path, func(t *testing.T) {
			got, err := InputBase(tt.path)
			if tt.errText != "" {
				if err == nil || !strings.Contains(err.Error(), tt.errText) {
					t.Fatalf("InputBase() error = %v", err)
				}
				return
			}
			if err != nil || got != tt.want {
				t.Fatalf("InputBase() = %q, %v; want %q", got, err, tt.want)
			}
		})
	}
}

func TestNextIndex(t *testing.T) {
	got, err := NextIndex(
		"番組",
		queue.ContainerMKV,
		[]string{"/output/番組_02.mkv", "/output/other_99.mkv"},
		[]string{"番組_09.MKV", "番組_abc.mkv", "番組_100.mp4", "番組2_30.mkv"},
	)
	if err != nil {
		t.Fatalf("NextIndex() error = %v", err)
	}
	if got != 10 {
		t.Fatalf("NextIndex() = %d, want 10", got)
	}

	got, err = NextIndex("番組", queue.ContainerMP4, nil, nil)
	if err != nil || got != 1 {
		t.Fatalf("NextIndex(empty) = %d, %v; want 1", got, err)
	}
}

func TestNextIndexWithSuffixesAndUnnumberedNames(t *testing.T) {
	got, err := NextIndex("foo", queue.ContainerMKV,
		[]string{"/output/foo_01_A.mkv", "/output/foo_01_B.mkv", "/output/foo_02_特別編.mkv"},
		[]string{"foo_02.C.mkv", "foo.mkv", "foo_特別編.mkv", "foo_99_D.mp4"})
	if err != nil || got != 3 {
		t.Fatalf("NextIndex() = %d, %v; want 3", got, err)
	}
	got, err = NextIndex("foo", queue.ContainerMP4, []string{"foo.mp4", "foo_特別編.mp4"}, nil)
	if err != nil || got != 1 {
		t.Fatalf("NextIndex() = %d, %v; want 1", got, err)
	}
}

func TestRenameOutput(t *testing.T) {
	for _, stem := range []string{"foo_01_A", "foo", "番組.特別編 B", " space "} {
		got, err := RenameOutput("/output/番組/foo_01.mkv", stem)
		if err != nil || got != "/output/番組/"+stem+".mkv" {
			t.Fatalf("RenameOutput(%q) = %q, %v", stem, got, err)
		}
	}
	for _, stem := range []string{"", " ", ".", "..", "a/b", "a\x00b"} {
		if _, err := RenameOutput("/output/foo_01.mp4", stem); err == nil {
			t.Fatalf("RenameOutput(%q) accepted", stem)
		}
	}
}

func TestOutputPaths(t *testing.T) {
	tests := []struct {
		name      string
		start     int
		count     int
		container queue.Container
		want      []string
	}{
		{
			name:      "minimum two digits",
			start:     1,
			count:     3,
			container: queue.ContainerMKV,
			want: []string{
				"/output/番組_01.mkv",
				"/output/番組_02.mkv",
				"/output/番組_03.mkv",
			},
		},
		{
			name:      "expands for highest number",
			start:     99,
			count:     3,
			container: queue.ContainerMP4,
			want: []string{
				"/output/番組_099.mp4",
				"/output/番組_100.mp4",
				"/output/番組_101.mp4",
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := OutputPaths("/output", "番組", tt.start, tt.count, tt.container)
			if err != nil {
				t.Fatalf("OutputPaths() error = %v", err)
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Fatalf("OutputPaths() = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestOutputPathsValidation(t *testing.T) {
	tests := []struct {
		name      string
		directory string
		base      string
		start     int
		count     int
		container queue.Container
	}{
		{"relative directory", "output", "name", 1, 1, queue.ContainerMKV},
		{"empty base", "/output", "", 1, 1, queue.ContainerMKV},
		{"base with slash", "/output", "a/b", 1, 1, queue.ContainerMKV},
		{"zero start", "/output", "name", 0, 1, queue.ContainerMKV},
		{"zero count", "/output", "name", 1, 0, queue.ContainerMKV},
		{"bad container", "/output", "name", 1, 1, "webm"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := OutputPaths(tt.directory, tt.base, tt.start, tt.count, tt.container); err == nil {
				t.Fatal("OutputPaths() error = nil")
			}
		})
	}
}
