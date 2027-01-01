
function documented({ node, sourceCode, strict }) {
  const comments = sourceCode.getCommentsInside(node);
  const statement = node.type === 'FunctionDeclaration' ? node : sourceCode.getAncestors(node).findLast(({ type }) => ['ExpressionStatement', 'VariableDeclaration', 'ReturnStatement'].includes(type));
  const previous = statement && sourceCode.getCommentsBefore(statement).at(-1);
  if (previous && previous.loc.end.line + 1 === node.loc.start.line) comments.push(previous);
  const next = sourceCode.getTokenAfter(node, { includeComments: true, filter: ({ value }) => ![')', ';', ','].includes(value) });
  if (next?.loc.start.line === node.loc.end.line && ['Block', 'Line'].includes(next.type)) comments.push(next);
  if (strict) return comments.some(({ value }) => value.trim().split(/\s+/).length >= 6
    && /\b(?:cannot|must not|must never|because|retry|already recorded)\b/i.test(value));
  return comments.some(({ value }) => /[a-z]{2,}\s+\w+/i.test(value.trim()));
}

// Scope references distinguish a read from a shadowed name or an unused binding.
function usesCause({ node, sourceCode }) {
  for (const variable of sourceCode.getDeclaredVariables(node)) {
    if (!variable.defs.some(({ type }) => ['Parameter', 'CatchClause'].includes(type))) continue;
    for (const ref of variable.references) {
      if (ref.isRead() && !['UnaryExpression', 'ExpressionStatement'].includes(ref.identifier.parent.type)) return true;
    }
  }
  return false;
}

// Recognize explicit boundary outcomes, including nested HTTP responses.
function failureProperty({ key, value }) {
  if (key?.name === 'ok') return (value.expression ?? value).value === false;
  if (key?.name === 'failed') return value.value === true;
  if (key?.name === 'error') return value.value !== null && value.name !== 'undefined';
  if (key?.name === 'status') return value.value >= 400 && value.value <= 599;
  return ['body', 'outcome', 'response'].includes(key?.name) && failureValue({ value });
}

const failureCalls = new Set([
  'fail', 'reject', 'deny', 'denied', 'warn', 'report', 'unavailable', 'failed', 'rejected',
  'setUnavailable', 'setFailedAttempt', 'setReadFailed', 'setFailed', 'failSequence',
]);

function failureValue({ value }) {
  switch (value?.type) {
    case 'ChainExpression':
    case 'TSAsExpression': return failureValue({ value: value.expression });
    case 'ConditionalExpression': return failureValue({ value: value.consequent }) && failureValue({ value: value.alternate });
    case 'ObjectExpression': return value.properties.some(failureProperty);
    case 'CallExpression': {
      const name = value.callee.property?.name ?? value.callee.name;
      if (failureCalls.has(name) || /^invalid(?:[A-Z]\w*)?$|(?:Denied|Failed|[Ff]ailure|[Rr]efusal|[Ee]rror)$/.test(name)) return true;
      if (name === 'setStatus') return /failed|unavailable/.test(value.arguments[0]?.value);
      return ['send', 'respond', 'resolve'].includes(name) && value.arguments.some(({ ...value }) => failureValue({ value }));
    }
    default: return false;
  }
}

function handlesFailure({ body }) {
  switch (body.type) {
    case 'BlockStatement': return body.body.some(({ ...body }) => handlesFailure({ body }));
    case 'IfStatement': return handlesFailure({ body: body.consequent });
    case 'VariableDeclaration': return body.declarations.some(({ init }) => failureValue({ value: init }));
    case 'ThrowStatement': return true;
    case 'ReturnStatement': return failureValue({ value: body.argument });
    case 'ExpressionStatement': return failureValue({ value: body.expression.right ?? body.expression });
    default: return failureValue({ value: body });
  }
}

// Resolve local definitions only. Imported callbacks have no body in this file.
function rejectionHandler({ argument, sourceCode }) {
  if (argument?.type !== 'Identifier') return argument;
  let scope = sourceCode.getScope(argument);
  while (scope && !scope.set.has(argument.name)) scope = scope.upper;
  const definition = scope?.set.get(argument.name)?.defs[0]?.node;
  if (definition?.type === 'FunctionDeclaration') return definition;
  if (definition?.type === 'VariableDeclarator' && definition.parent.kind === 'const') return definition.init;
}

export default {
  meta: { type: 'problem', schema: [] },
  create({ sourceCode, report, filename, settings }) {
    const ranges = settings?.changedCatches?.[filename] ?? [];
    const changed = ({ node }) => ranges.some(({ 0: first, 1: last }) => first <= node.loc.end.line && last >= node.loc.start.line);
    function check({ node }) {
      const strict = changed({ node });
      if (usesCause({ node, sourceCode }) || (!strict && handlesFailure({ body: node.body }))) return;
      if (documented({ node, sourceCode, strict })) return;
      report({ node, message: 'Report the cause, propagate failure or explain why ignoring it is safe here.' });
    }
    return {
      CatchClause({ parent }) { check({ node: parent.handler }); },
      CallExpression({ callee, arguments: args }) {
        const method = callee.property?.name ?? callee.property?.value;
        if (method !== 'catch' && method !== 'then') return;
        const argument = args[method === 'catch' ? 0 : 1];
        const node = rejectionHandler({ argument, sourceCode });
        if (!['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'].includes(node?.type)) return;
        if (node !== argument && !changed({ node }) && documented({ node: argument, sourceCode })) return;
        check({ node });
      },
    };
  },
};
