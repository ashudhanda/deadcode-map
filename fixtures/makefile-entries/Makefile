# node comment-only.js
VAR_ONLY = var-only.js
CHECK = ci/var-check.js

plain:
	node plain-live.js

path:
	python ci/check.py
	python -m ci.mod
	node --config=ci/flag.js app.js

var:
	node $(CHECK)

cdsub:
	cd sub && node inner.js

semi: ; node semi.js

echoctl:
	echo echo-only.js
	@rm -f rm-only.js

prereq: prereq-only.js
	echo done

EXTRA = ci/extra.js
EXTRA += ci/extra2.js
export EXPORTED = ci/exported.js
FALLBACK ?= ci/fallback.js

define TEMPLATE
node define-only.js
endef

include extra.mk

more:
	node $(EXTRA)
	node ${EXPORTED}
	node $(FALLBACK)
	$(PYTHON) ci/unknown-var.js
	node $(CURDIR)/ci/curdir.js
	-node ci/dash.js
	+node ci/plus.js

cont:
	node \
	ci/cont.js

cdctl:
	cd sub
	node inner2.js
