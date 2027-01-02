import { Renderer } from '@openuidev/react-lang';
import { ThemeProvider } from '@openuidev/intelligent-ui-library';
import type { ScreenProps } from '../contract.js';
import { OpenUiHostContext } from './host.js';
import { screenLibrary } from './library.js';
import { useOpenUiScreen } from './OpenUiScreen.hooks.js';

/** No tool provider is passed: a screen cannot call anything by itself. */
export function OpenUiScreen(props: ScreenProps) {
  const screen = useOpenUiScreen(props);
  return <OpenUiHostContext.Provider value={props.host}>
    <div onClickCapture={screen.click} onAuxClickCapture={screen.click}>
      <ThemeProvider mode={props.host.colorScheme}>
        <Renderer library={screenLibrary} response={props.source} isStreaming={props.streaming} publishObservability={false}
          onAction={screen.act} onParseResult={screen.parse} onError={screen.setErrors} />
      </ThemeProvider>
    </div>
  </OpenUiHostContext.Provider>;
}
