'use strict';

/**
 * Plain-object snapshot of a tree-sitter syntax tree (batch 137).
 *
 * Why: in the pinned tree-sitter 0.21 Node binding, every SyntaxNode
 * property getter marshals the node across the JS/native boundary
 * (marshalNode + a native call), and every child lookup unmarshals a
 * fresh wrapper. A CPU profile of a 107 KiB Java file put ~75% of
 * parse time in that marshalling (get type 28%, unmarshalNode 14%,
 * get parent 10%, namedChild 9%, get namedChildCount 7%) and only
 * ~3% in the actual parse — and the parsers walk the tree five to
 * eight times per file, re-marshalling every node on every pass.
 *
 * snapshotTree() converts the native tree into plain JS objects in
 * ONE cursor pass. The TreeCursor exposes type, indexes, named /
 * missing flags and field names without unmarshalling nodes, so the
 * conversion reads each node's data exactly once. Every later pass
 * then runs on plain objects with zero native calls.
 *
 * Positions (startPosition / endPosition) are computed lazily from
 * a line-offset table built from the source: row is the count of
 * '\n' before the index, column the UTF-16 distance from the line
 * start — verified identical to the cursor's points on CRLF, lone
 * CR, tabs and multi-byte text. Most nodes never need a position
 * (only definitions, imports, calls and unreachable ranges read
 * one), so the lazy form keeps two native calls and two object
 * allocations per node out of the conversion.
 *
 * The snapshot deliberately mimics the slice of the SyntaxNode API
 * the parsers use — type, startIndex, endIndex, startPosition,
 * endPosition, isMissing, isNamed, parent, namedChildCount,
 * childCount, namedChild(i), child(i), childForFieldName(name),
 * children, namedChildren — so parser logic is unchanged. Child
 * order, named/anonymous split, field assignment and positions are
 * the tree's own, so a snapshot parse is identical to a native one
 * (verified per file by the batch-137 identity harness).
 */

class SnapshotNode {
  constructor(type, startIndex, endIndex, isMissing, isNamed, parent, fieldName, lines) {
    this.type = type;
    this.startIndex = startIndex;
    this.endIndex = endIndex;
    this.isMissing = isMissing;
    this.isNamed = isNamed;
    this.parent = parent;
    this.children = [];
    this.namedChildren = [];
    // Field name this node carries within its parent (null for the
    // root and for children the grammar assigns no field).
    this.fieldName = fieldName;
    this._lines = lines;
    this._startPosition = null;
    this._endPosition = null;
  }

  get startPosition() {
    if (this._startPosition === null) this._startPosition = positionOf(this._lines, this.startIndex);
    return this._startPosition;
  }

  get endPosition() {
    if (this._endPosition === null) this._endPosition = positionOf(this._lines, this.endIndex);
    return this._endPosition;
  }

  get namedChildCount() {
    return this.namedChildren.length;
  }

  get childCount() {
    return this.children.length;
  }

  namedChild(index) {
    return index >= 0 && index < this.namedChildren.length ? this.namedChildren[index] : null;
  }

  child(index) {
    return index >= 0 && index < this.children.length ? this.children[index] : null;
  }

  childForFieldName(name) {
    for (const c of this.children) {
      if (c.fieldName === name) return c;
    }
    return null;
  }
}

/** Line start offsets: lines[r] is the index where row r begins. */
function lineStartsOf(src) {
  const lines = [0];
  for (let i = 0; i < src.length; i++) {
    if (src.charCodeAt(i) === 10) lines.push(i + 1);
  }
  return lines;
}

function positionOf(lines, index) {
  let lo = 0;
  let hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return { row: lo, column: index - lines[lo] };
}

function nodeFromCursor(cursor, parent, lines) {
  const fieldName = cursor.currentFieldName;
  return new SnapshotNode(
    cursor.nodeType,
    cursor.startIndex,
    cursor.endIndex,
    Boolean(cursor.nodeIsMissing),
    Boolean(cursor.nodeIsNamed),
    parent,
    fieldName == null ? null : fieldName,
    lines,
  );
}

function attach(parent, node) {
  parent.children.push(node);
  if (node.isNamed) parent.namedChildren.push(node);
}

/**
 * Convert a native tree-sitter root node into a SnapshotNode tree.
 * `src` is the exact string the tree was parsed from (the parsers'
 * UTF-16 callback form keeps indexes in JS string units, so the
 * line table lines up with node indexes). Iterative cursor DFS:
 * children attach in document order, exactly as the native
 * child()/namedChild() sequences present them.
 */
function snapshotTree(rootNode, src) {
  const lines = lineStartsOf(src);
  const cursor = rootNode.walk();
  const root = nodeFromCursor(cursor, null, lines);
  let current = root;
  for (;;) {
    if (cursor.gotoFirstChild()) {
      const child = nodeFromCursor(cursor, current, lines);
      attach(current, child);
      current = child;
      continue;
    }
    if (cursor.gotoNextSibling()) {
      const sibling = nodeFromCursor(cursor, current.parent, lines);
      attach(current.parent, sibling);
      current = sibling;
      continue;
    }
    let moved = false;
    while (cursor.gotoParent()) {
      current = current.parent;
      if (cursor.gotoNextSibling()) {
        const sibling = nodeFromCursor(cursor, current.parent, lines);
        attach(current.parent, sibling);
        current = sibling;
        moved = true;
        break;
      }
    }
    if (!moved) break;
  }
  return root;
}

module.exports = { snapshotTree, SnapshotNode };
