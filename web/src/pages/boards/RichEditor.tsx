import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Bold, Code, Heading2, Italic, Link2, List, ListOrdered, Quote, Redo2, Strikethrough, Underline, Undo2 } from 'lucide-react';

/** Ältere Beschreibungen sind reiner Text: in Absätze umwandeln (HTML-Zeichen escapen) */
const toHtml = (v: string) => (!v ? '' : /^\s*<(p|h\d|ul|ol|blockquote|pre)[\s>]/i.test(v) ? v : v.split(/\n{2,}/).map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</p>`).join(''));

/** Formatierter Text (Fett, Listen, Überschrift, Link …) – gespeichert als HTML, angezeigt nur über das Schema des Editors */
export function RichEditor({ value, onChange, label = 'Beschreibung' }: { value: string; onChange: (html: string) => void; label?: string }) {
  const editor = useEditor({
    extensions: [StarterKit.configure({ heading: { levels: [2, 3] }, link: { openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto'] } })],
    content: toHtml(value),
    editorProps: { attributes: { class: 'rte-body', role: 'textbox', 'aria-multiline': 'true', 'aria-label': label } },
    onUpdate: ({ editor: e }) => onChange(e.isEmpty ? '' : e.getHTML()),
  });
  const st = useEditorState({
    editor,
    selector: (s) => ({
      bold: s.editor?.isActive('bold'), italic: s.editor?.isActive('italic'), underline: s.editor?.isActive('underline'), strike: s.editor?.isActive('strike'),
      h2: s.editor?.isActive('heading', { level: 2 }), ul: s.editor?.isActive('bulletList'), ol: s.editor?.isActive('orderedList'),
      quote: s.editor?.isActive('blockquote'), code: s.editor?.isActive('codeBlock'), link: s.editor?.isActive('link'),
      undo: s.editor?.can().undo(), redo: s.editor?.can().redo(),
    }),
  });
  if (!editor) return null;
  const c = () => editor.chain().focus();
  const setLink = () => {
    const prev = editor.getAttributes('link').href as string | undefined;
    const url = window.prompt('Adresse des Links (leer = Link entfernen)', prev ?? 'https://');
    if (url === null) return;
    if (url.trim() === '') { c().extendMarkRange('link').unsetLink().run(); return; }
    c().extendMarkRange('link').setLink({ href: /^(https?:|mailto:)/i.test(url.trim()) ? url.trim() : `https://${url.trim()}` }).run();
  };
  const Btn = ({ title, on, active, disabled, children }: { title: string; on: () => void; active?: boolean; disabled?: boolean; children: React.ReactNode }) => (
    <button type="button" title={title} aria-label={title} aria-pressed={active ?? false} disabled={disabled} className={active ? 'on' : ''} onMouseDown={(e) => e.preventDefault()} onClick={on}>{children}</button>
  );
  return (
    <div className="rte">
      <div className="rte-bar" role="toolbar" aria-label="Textformatierung">
        <Btn title="Fett" active={st?.bold} on={() => c().toggleBold().run()}><Bold size={16} /></Btn>
        <Btn title="Kursiv" active={st?.italic} on={() => c().toggleItalic().run()}><Italic size={16} /></Btn>
        <Btn title="Unterstrichen" active={st?.underline} on={() => c().toggleUnderline().run()}><Underline size={16} /></Btn>
        <Btn title="Durchgestrichen" active={st?.strike} on={() => c().toggleStrike().run()}><Strikethrough size={16} /></Btn>
        <span className="sep" />
        <Btn title="Überschrift" active={st?.h2} on={() => c().toggleHeading({ level: 2 }).run()}><Heading2 size={16} /></Btn>
        <Btn title="Aufzählung" active={st?.ul} on={() => c().toggleBulletList().run()}><List size={16} /></Btn>
        <Btn title="Nummerierte Liste" active={st?.ol} on={() => c().toggleOrderedList().run()}><ListOrdered size={16} /></Btn>
        <Btn title="Zitat" active={st?.quote} on={() => c().toggleBlockquote().run()}><Quote size={16} /></Btn>
        <Btn title="Code" active={st?.code} on={() => c().toggleCodeBlock().run()}><Code size={16} /></Btn>
        <Btn title="Link" active={st?.link} on={setLink}><Link2 size={16} /></Btn>
        <span className="sep" />
        <Btn title="Rückgängig" disabled={!st?.undo} on={() => c().undo().run()}><Undo2 size={16} /></Btn>
        <Btn title="Wiederholen" disabled={!st?.redo} on={() => c().redo().run()}><Redo2 size={16} /></Btn>
      </div>
      <EditorContent editor={editor} />
    </div>
  );
}
