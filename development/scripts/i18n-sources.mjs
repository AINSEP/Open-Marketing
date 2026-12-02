import { extname } from 'node:path';
import ts from 'typescript';

function translationKey({ node }) {
 if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== 't') return;
 const [arg] = node.arguments;
 if (!arg) return;
 if (ts.isStringLiteralLike(arg)) return arg.text;
 if (!ts.isObjectLiteralExpression(arg)) return;
 const property = arg.properties.find(prop => ts.isPropertyAssignment(prop) && prop.name.text === 'key');
 if (property && ts.isStringLiteralLike(property.initializer)) return property.initializer.text;
}

/** Use slice names under Studio's slice layers, and layer names elsewhere. Root copy belongs to app. */
export function collectKeys({ file, source, areas }) {
 const [layer, slice] = file.split('/');
 const area = !slice ? 'app' : ['entities', 'features', 'pages', 'widgets'].includes(layer) ? slice.replace(extname(slice), '') : layer;
 const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
 if (ast.parseDiagnostics.length) throw new Error(`Cannot parse Studio source ${file}`);
 function visit({ node }) {
  const key = translationKey({ node });
  if (key?.trim()) {
   const keys = areas.get(area) ?? new Map();
   keys.set(key, keys.get(key) ?? file.slice(0, 160));
   areas.set(area, keys);
  }
  ts.forEachChild(node, child => visit({ node: child }));
 }
 visit({ node: ast });
}

/** Match the translator's {name} syntax and retain repeated placeholders. */
export const placeholderSignature = ({ text }) => (text.match(/\{\w+\}/g) ?? []).sort().join(' ');
