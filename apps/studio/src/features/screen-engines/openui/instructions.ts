/** What the model is told. Built from the library's own prompt, so the signatures never drift. */
import { promptOptions } from '@openuidev/intelligent-ui-library';
import { screenOpenMark } from '../slot.js';
// Nothing here may import the screen runtime: every icon file names each file the engine needs.
import { removedComponents, screenLibrary } from './library.js';

const preamble = ({ fence }: { fence: string }): string => [
  'The person has turned on drawn screens in this chat. When a layout, inputs, a table, a chart or a calculator would answer better than prose, draw one. Otherwise answer in plain text as usual.',
  'To draw, write a complete openui-lang program inside one fenced block whose first line is exactly ' + fence + ' and whose last line is ```. Words outside the block are shown as normal chat text.',
  'To change a screen you drew earlier, write the whole new program in a new block.',
  'Writing the block is what shows the screen: in the chat, or on the Playground board while the person has that page open. No tool draws it or checks it, so call none for that and do not say you could not confirm it.',
  // Both ways of drawing are on at once, and a model given both draws the same thing twice.
  'While drawn screens are on, this block takes the place of the card tools: do not use search_components, describe_component or assistant_render_ui to lay out cards, forms, tables or charts, and never draw the same content both ways.',
  'A screen cannot call tools. Anything that must be looked up, sent, paid for, posted or deleted is asked with @ToAssistant and handled by you with your tools and their approval cards.',
].join('\n');

const naming = new RegExp('\\b(' + removedComponents.join('|') + ')\\b');

export function openUiInstructions({ version }: { version: string }): string {
  return screenLibrary.prompt({
    ...promptOptions,
    preamble: preamble({ fence: screenOpenMark + 'openui@' + version }),
    toolCalls: false,
    additionalRules: promptOptions.additionalRules?.filter(rule => !naming.test(rule)),
  });
}
