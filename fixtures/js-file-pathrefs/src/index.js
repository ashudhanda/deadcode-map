'use strict';

// Live entry point. Its strings name OTHER things that share a stem
// with dead files below — none of them is a reference to those files
// (batch 30: a file is string-referenced only when a string names the
// file by path):
//  - './components/common/Link.js' imports the live common/Link.js,
//    not src/components/svg/Link.js (same stem, different file);
//  - `title: 'Link'` is a page label, not a module reference;
//  - 'react' is a package name, not src/lib/react.js;
//  - the labels.json values are UI strings, not references.
// The three `keptBy*` strings DO name files by path, so those files
// stay REVIEW (relative path, bare filename, alias-prefixed suffix).
import { CommonLink } from './components/common/Link.js';
import { loadKept } from './sub/loader.js';

const title = 'Link';
const pkg = 'react';
const keptByPath = './kept-by-path.js';
const keptByName = 'kept-by-name.js';
const keptBySuffix = '@/components/svg/KeptSvg.js';

console.log(CommonLink(), loadKept(), title, pkg, keptByPath, keptByName, keptBySuffix);
