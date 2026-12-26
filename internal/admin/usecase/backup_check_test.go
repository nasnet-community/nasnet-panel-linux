package usecase

import (
	"strings"
	"testing"
)

const goodDump = `--
-- PostgreSQL database dump
--
\restrict aB3
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
CREATE FUNCTION public.touch() RETURNS trigger LANGUAGE plpgsql AS $_$
BEGIN
  NEW.v := '\d' || $1;
  COMMIT;
END;
$_$;
CREATE TABLE public.settings (
    key text DEFAULT 'it''s; \x'::text,
    value text DEFAULT E'a\'b',
    "odd "" name" text,
    CONSTRAINT kind CHECK (
CASE
    WHEN (key = ''::text) THEN true
    ELSE false
END)
);
/* a comment \! with /* another */ in it */
CREATE TABLE public.users (id integer); -- and a \! here
CREATE TABLE public.nodes (id integer);
CREATE TABLE public.subscriptions (id integer);
COPY public.settings (key, value, "odd name") FROM stdin;
\\! touch x	it's	\N
COMMIT;
\.
\unrestrict aB3
--
-- PostgreSQL database dump complete
--
`

// psql runs a backslash command wherever it finds one outside quotes, and a COMMIT in
// the middle of a line ends the transaction like one at its start.
func TestCheckDump_CommandsAnywhereInALine(t *testing.T) {
	if err := checkDump(strings.NewReader(goodDump)); err != nil {
		t.Fatalf("a good dump: %v", err)
	}
	const at = "CREATE TABLE public.nodes"
	for _, bad := range []string{
		"\\! touch x\n",
		"SELECT 1; \\! touch x\n",
		"SELECT 1 \\g |sh\n",
		"SELECT 'a' \\! touch x\n",
		"SELECT 'a\\' \\! touch x '\n",
		"SELECT '\nCOPY t FROM stdin;\n'; \\! touch x\n",
		"SELECT (\nCOPY t FROM stdin;\n\\! touch x\n",
		"COPY t(a) FROM 'x FROM stdin;\n'; \\! touch x\n",
		"COPY \"t FROM stdin;\n\"; \\! touch x\n",
		"/* a */ \\! touch x\n",
		"SELECT $a$ \\ $a$ \\! touch x\n",
		"SELECT 1; COMMIT; DROP TABLE x;\n",
		"SELECT 1; commit\n;\n",
		"SELECT 1; /* a */ ROLLBACK;\n",
		"SELECT '" + strings.Repeat("a", 2<<20) + "'; \\! touch x\n",
	} {
		if err := checkDump(strings.NewReader(strings.Replace(goodDump, at, bad+at, 1))); err == nil {
			t.Errorf("let through: %.60q", bad)
		}
	}
}
