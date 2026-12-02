-- A form is either a "request" (has status: open / in progress / resolved) or a "record" (only to look at, e.g. invoices), and belongs to a company.
ALTER TABLE forms ADD COLUMN kind text NOT NULL DEFAULT 'request' CHECK (kind IN ('request', 'record'));
ALTER TABLE forms ADD COLUMN company text NOT NULL DEFAULT '';
