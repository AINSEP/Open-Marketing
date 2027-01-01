import { it, expect, vi } from 'vitest';
import parser from '@typescript-eslint/parser';
import rule from '../eslint-rules/no-silent-catch.mjs';

function violations({ body, changed }) {
 const ast = parser.parse('try {} catch { ' + body + ' }', { comment: true, loc: true, allowReturnOutsideFunction: true });
 const report = vi.fn();
 const filename = 'fixture.ts';
 const sourceCode = { getDeclaredVariables: () => [], getCommentsInside: () => ast.comments,
  getAncestors: () => [], getTokenAfter: () => undefined };
 const settings = { changedCatches: { [filename]: changed ? [[1, 1]] : [[2, 3]] } };
 rule.create({ sourceCode, report, filename, settings }).CatchClause({ parent: ast.body[0] });
 return report.mock.calls.length;
}

it.each(['/* ignore this */', 'return { ok: false };', 'return localFailure({});'])('requires a cause for changed catches containing %s', body => {
 expect(violations({ body, changed: false })).toBe(0);
 expect(violations({ body, changed: true })).toBe(1);
});
