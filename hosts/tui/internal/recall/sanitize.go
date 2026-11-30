package recall

import (
	"reflect"
	"strconv"
	"strings"
)

func Sanitize(s string) string {
	if !needsSanitize(s) {
		return s
	}
	runes := []rune(s)
	var out strings.Builder
	out.Grow(len(s))
	for i := 0; i < len(runes); i++ {
		r := runes[i]
		switch {
		case r == 0x1b:
			i = skipEscape(runes, i+1) - 1
		case r == 0x9b:
			i = skipCSI(runes, i+1) - 1
		case r == 0x9d || r == 0x90 || r == 0x98 || r == 0x9e || r == 0x9f:
			i = skipString(runes, i+1) - 1
		case r == '\n' || r == '\t':
			out.WriteRune(r)
		case r < 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f):
		default:
			out.WriteRune(r)
		}
	}
	return out.String()
}

func Visible(s string) string {
	if !needsSanitize(s) && !strings.ContainsRune(s, '\\') {
		return s
	}
	q := strconv.QuoteToASCII(s)
	return q[1 : len(q)-1]
}

func needsSanitize(s string) bool {
	for _, r := range s {
		if r == 0x1b || r == 0x7f || (r < 0x20 && r != '\n' && r != '\t') || (r >= 0x80 && r <= 0x9f) {
			return true
		}
	}
	return false
}

func skipEscape(r []rune, i int) int {
	if i >= len(r) {
		return i
	}
	switch r[i] {
	case '[':
		return skipCSI(r, i+1)
	case ']', 'P', 'X', '^', '_':
		return skipString(r, i+1)
	}
	for i < len(r) && r[i] >= 0x20 && r[i] <= 0x2f {
		i++
	}
	if i < len(r) {
		i++
	}
	return i
}

func skipCSI(r []rune, i int) int {
	for i < len(r) && r[i] >= 0x30 && r[i] <= 0x3f {
		i++
	}
	for i < len(r) && r[i] >= 0x20 && r[i] <= 0x2f {
		i++
	}
	if i < len(r) && r[i] >= 0x40 && r[i] <= 0x7e {
		i++
	}
	return i
}

func skipString(r []rune, i int) int {
	for i < len(r) {
		switch {
		case r[i] == 0x07 || r[i] == 0x9c:
			return i + 1
		case r[i] == 0x1b && i+1 < len(r) && r[i+1] == '\\':
			return i + 2
		}
		i++
	}
	return i
}

func sanitizeValue(v reflect.Value) {
	switch v.Kind() {
	case reflect.Pointer, reflect.Interface:
		if !v.IsNil() {
			sanitizeValue(v.Elem())
		}
	case reflect.String:
		if v.CanSet() {
			v.SetString(Sanitize(v.String()))
		}
	case reflect.Struct:
		for i := 0; i < v.NumField(); i++ {
			if v.Type().Field(i).Tag.Get("sanitize") == "-" {
				continue
			}
			sanitizeValue(v.Field(i))
		}
	case reflect.Slice, reflect.Array:
		for i := 0; i < v.Len(); i++ {
			sanitizeValue(v.Index(i))
		}
	case reflect.Map:
		for _, k := range v.MapKeys() {
			elem := reflect.New(v.Type().Elem()).Elem()
			elem.Set(v.MapIndex(k))
			sanitizeValue(elem)
			clean := reflect.ValueOf(Sanitize(k.String()))
			if k.Kind() != reflect.String {
				clean = k
			} else {
				v.SetMapIndex(k, reflect.Value{})
			}
			v.SetMapIndex(clean, elem)
		}
	}
}
