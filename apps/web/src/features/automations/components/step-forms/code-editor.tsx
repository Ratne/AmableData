import { autocompletion, completeFromList } from '@codemirror/autocomplete';
import { javascript } from '@codemirror/lang-javascript';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import { useEffect, useRef } from 'react';

// https://codemirror.net/examples/autocompletion/ and https://codemirror.net/examples/config/
export default function CodeEditor({
  value,
  onChange,
  disabled,
  names,
  libraries,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  names: string[];
  libraries: string[];
  label: string;
}) {
  const element = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const options = useRef(new Compartment());
  const current = useRef({ value, onChange, label });
  current.current = { value, onChange, label };
  const aliases = JSON.stringify(names);
  const modules = JSON.stringify(libraries);
  useEffect(() => {
    if (!element.current) return;
    const instance = new EditorView({
      parent: element.current,
      state: EditorState.create({
        doc: current.current.value,
        extensions: [
          basicSetup,
          javascript(),
          options.current.of([]),
          EditorView.lineWrapping,
          EditorView.cspNonce.of(
            document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce ?? '',
          ),
          EditorView.contentAttributes.of({ 'aria-label': current.current.label }),
          EditorView.theme({
            '&': {
              fontSize: '13px',
              minHeight: '17rem',
              background: 'var(--background)',
              color: 'var(--foreground)',
            },
            '.cm-content': { fontFamily: 'var(--font-mono, monospace)' },
            '.cm-gutters': {
              background: 'var(--muted)',
              color: 'var(--muted-foreground)',
              borderRight: '1px solid var(--border)',
            },
            '.cm-activeLine': { background: 'color-mix(in srgb,var(--primary) 7%, transparent)' },
            '.cm-activeLineGutter': { background: 'var(--muted)' },
            '.cm-tooltip': { background: 'var(--popover)', color: 'var(--popover-foreground)' },
            '&.cm-focused': { outline: '2px solid var(--ring)' },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) current.current.onChange(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = instance;
    return () => {
      instance.destroy();
      view.current = null;
    };
  }, []);
  useEffect(() => {
    const instance = view.current;
    if (instance && value !== instance.state.doc.toString())
      instance.dispatch({ changes: { from: 0, to: instance.state.doc.length, insert: value } });
  }, [value]);
  useEffect(() => {
    const inputNames = JSON.parse(aliases) as string[];
    const libNames = JSON.parse(modules) as string[];
    const globals = [
      'inputData',
      'time',
      'fetch',
      'console',
      'require',
      'return',
      'output',
      'await',
      'const',
      'JSON',
      'Date',
    ];
    const globalComplete = completeFromList(globals.map((label) => ({ label, type: 'keyword' })));
    view.current?.dispatch({
      effects: options.current.reconfigure([
        EditorState.readOnly.of(disabled),
        EditorView.editable.of(!disabled),
        autocompletion({
          override: [
            (context) => {
              const property = context.matchBefore(/(?:inputData|time|console)\.\w*/);
              if (property) {
                const [owner] = property.text.split('.');
                const labels =
                  owner === 'inputData'
                    ? inputNames
                    : owner === 'time'
                      ? ['now']
                      : ['log', 'warn', 'error', 'info', 'debug'];
                return {
                  from: property.from + property.text.indexOf('.') + 1,
                  options: labels.map((label) => ({ label, type: 'property' })),
                  validFor: /^\w*$/,
                };
              }
              const lib = context.matchBefore(/require\(["'][^"']*/);
              if (lib)
                return {
                  from: lib.from + 9,
                  options: libNames.map((label) => ({ label, type: 'namespace' })),
                };
              return globalComplete(context);
            },
          ],
        }),
      ]),
    });
  }, [aliases, modules, disabled]);
  return <div ref={element} className="min-w-0 overflow-hidden rounded-md border" />;
}
