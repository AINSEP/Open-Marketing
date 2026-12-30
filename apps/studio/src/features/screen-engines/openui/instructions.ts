/** What the model is told. Built from the library's own prompt, so the signatures never drift. */
import { promptOptions } from '@openuidev/intelligent-ui-library';
import { screenFence } from '../reply.js';
import { removedComponents, screenLibrary } from './library.js';

const preamble = ({ fence }: { fence: string }): string => [
  'The person has turned on drawn screens in this chat. When a layout, inputs, a table, a chart, a calculator or a map would answer better than prose, draw one. Otherwise answer in plain text as usual.',
  'To draw, write a complete openui-lang program inside one fenced block whose first line is exactly ' + fence + ' and whose last line is ```. Words outside the block are shown as normal chat text.',
  'To change a screen you drew earlier, write the whole new program in a new block.',
  'A screen cannot call tools. Anything that must be looked up, sent, paid for, posted or deleted is asked with @ToAssistant and handled by you with your tools and their approval cards.',
].join('\n');

const naming = new RegExp('\\b(' + removedComponents.join('|') + ')\\b|photo');

export function openUiInstructions({ version }: { version: string }): string {
  return screenLibrary.prompt({
    ...promptOptions,
    preamble: preamble({ fence: screenFence({ id: 'openui', version }) }),
    toolCalls: false,
    additionalRules: promptOptions.additionalRules?.filter(rule => !naming.test(rule)),
  });
}
