import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { id, item, list, str, uint, Product, Code, check, uncertain } from "./api.js";
import { Tools, Mode, Target, type Data } from "./tools.js";

const memo = Product.Memo;
const text = z.string().refine((x) => x.trim().length > 0);
const tags = z.array(text);
const status = z.enum(["PUBLISHED", "UNPUBLISHED"]);
const fields = {
  notepad: { title: text, brief: z.string(), content: z.string().min(1), tags, status },
  interpretation: { interpretation: text, tags, status },
  phrase: { phrase: text, interpretation: z.string(), tags, origin: z.string() },
  note: { note_type: text, note: text },
};
type Kind = keyof typeof fields;
const summary = item.extend({ title: text, status: str, type: str });
const notepadRowType = z.enum(["CHAPTER", "WORD"]);
const notepadRowFields = { chapter: z.string(), word: z.string().optional() };
const notepadRow = z.union([
  z.looseObject({ type: notepadRowType, data: z.object(notepadRowFields) }),
  z.looseObject({ type: notepadRowType, ...notepadRowFields }).transform(({ chapter, word, ...rest }) => ({
    ...rest,
    data: { chapter, ...(word === undefined ? {} : { word }) },
  })),
]);
const book = summary.extend({
  brief: z.string(),
  content: z.string(),
  tags,
  list: z.array(notepadRow),
});
const choices = z.enum(["CREATE", "UPDATE", "DELETE"]);

export function registerContent(t: Tools) {
  t.add(
    "list_notepads",
    "查询云词本摘要，支持按 ID 或分页。",
    { ids: list(id).optional(), limit: z.int().positive().optional(), offset: uint.optional() },
    async (a) => {
      const { notepads } = await t.api.read(memo, "/notepads", a, z.object({ notepads: z.array(summary) }));
      return { notepads: a.ids ? notepads.filter((b) => a.ids!.includes(b.id)) : notepads };
    },
  );
  t.add("get_notepad", "按 ID 获取云词本原文和解析章节、词表。", { id }, async (a) => {
    const r = await t.api.read(memo, "/notepads/" + a.id, {}, z.object({ notepad: book }));
    check(r.notepad.id === a.id, "词本 ID 不匹配", Code.Bad);
    return r;
  });
  for (const kind of Object.keys(fields) as Kind[]) registerKind(t, kind);
  t.executor(Target.Save, "创建或更新已预览的词本或个人资料");
  t.executor(Target.Delete, "删除预览中指定 ID 的对象，操作有破坏性");
}

function registerKind(t: Tools, kind: Kind) {
  const isBook = kind === "notepad",
    hasStatus = isBook || kind === "interpretation";
  const collection = kind + "s",
    path = "/" + collection;
  const form = z.strictObject(fields[kind] as Record<string, z.ZodType>);
  const name = { notepad: "云词本", phrase: "例句", interpretation: "释义", note: "助记" }[kind];
  const shape = {
    action: choices,
    id: id.optional(),
    voc_id: id.optional(),
    fields: form.partial().optional(),
  };
  t.add(
    "preview_" + kind + "_change",
    "预览" +
      name +
      "的 CREATE、UPDATE 或 DELETE。" +
      (isBook ? "" : "必须传 voc_id。") +
      "新增传完整 fields，修改传 id 和变更字段，删除只定位目标。请展示影响，等待用户确认。",
    shape,
    async (a) => {
      const create = a.action === "CREATE",
        remove = a.action === "DELETE";
      check(isBook ? !a.voc_id : !!a.voc_id, isBook ? "词本不接受 voc_id" : "需要 voc_id");
      check(create ? !a.id : !!a.id, "新增不能指定 ID，更新或删除需要内容 ID");
      check(
        remove ? !a.fields : a.fields && Object.keys(a.fields).length > 0,
        "新增和更新需传 fields，删除不接受 fields",
      );
      // Personal materials are scoped by word. Never select by display text or position.
      const lookup = async (): Promise<Data | undefined> => {
        if (isBook) {
          const { notepad } = await t.api.read(memo, path + "/" + a.id, {}, z.object({ notepad: book }));
          return notepad.id === a.id ? notepad : undefined;
        }
        const rows = await t.api.read(
          memo,
          path,
          { voc_id: a.voc_id },
          z.object({ [collection]: z.array(item) }),
        );
        return rows[collection].find((row) => row.id === a.id && row.status !== "DELETED");
      };
      const before = create ? undefined : await lookup();
      check(create || before, "目标不存在或不属于当前词，请核对 ID", Code.Conflict);
      const prior = Object.fromEntries(Object.keys(fields[kind]).map((key) => [key, before?.[key]]));
      // Upstream updates replace the full object. Merge only declared writable fields.
      const values = remove
        ? undefined
        : form.parse({ ...prior, ...(create && hasStatus ? { status: "UNPUBLISHED" } : {}), ...a.fields });
      const visibility = !hasStatus ? "该接口没有私密选项，内容可能公开" : (values?.status ?? before?.status);
      const target = remove ? Target.Delete : Target.Save;
      return t.preview(
        target,
        {
          kind,
          action: a.action,
          id: a.id,
          voc_id: a.voc_id,
          previous: before ? prior : undefined,
          changes: a.fields,
          visibility,
          impact: remove ? "将删除指定" + name : "将提交" + name,
        },
        async () => {
          if (!create)
            check(isDeepStrictEqual(before, await lookup()), "目标已变化，请重新预览", Code.Conflict);
          const endpoint = create ? path : path + "/" + a.id;
          const payload = create
            ? { [kind]: isBook ? values : { ...values, voc_id: a.voc_id } }
            : { id: a.id, [kind]: values };
          const needsCheck = remove && (kind === "note" || kind === "interpretation");
          if (needsCheck) {
            await t.api.write(memo, endpoint, {}, z.union([z.null(), z.undefined(), z.object({})]), true);
            try {
              if (await lookup()) uncertain();
            } catch {
              uncertain();
            }
            return { deleted: true, id: a.id };
          }
          const response = await t.api.write(
            memo,
            endpoint,
            remove ? {} : payload,
            z.object({ [kind]: item.extend({ status: str }) }),
            remove,
          );
          const saved = response[kind];
          if (!create && saved.id !== a.id) uncertain();
          if (remove && saved.status !== "DELETED") uncertain();
          return { action: a.action, [kind]: saved };
        },
      );
    },
    Mode.Preview,
  );
}
