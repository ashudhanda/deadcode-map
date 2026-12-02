'use strict';

// Entry point. lodash is used via a subpath import, express and
// @scope/pkg via plain require. dyn-dep is used only via a dynamic
// import (the umami telemetry.js shape). left-pad, moment, unused-dep
// and @dead/scope are never imported — they are only mentioned in prose.
const _ = require('lodash/fp');
const express = require('express');
const scoped = require('@scope/pkg');

async function main() {
  console.log(_.map, express, scoped);
  // A dynamic import is a real import: it must keep the dependency
  // live, even though its source never reaches the string index
  // (import specifiers are not free string mentions, batch 31).
  const dyn = await import('dyn-dep');
  console.log(dyn);
}

main();
