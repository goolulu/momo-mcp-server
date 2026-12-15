import { z } from "zod";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Product, check, Code, id, str, uint, opt, item, same, uncertain } from "./api.js";
import { Tools, Target, Mode, type Data } from "./tools.js";
const product = Product.Cards;
const deckPath = (deck: string) => "/decks/" + deck;
const revision = item.extend({ revision: uint });
const deckRow = revision.extend({ name: str, is_private: z.boolean() });
const chapterRow = revision.extend({ deck_id: id, name: str, card_ids: z.array(id) });
const chapterSet = revision.extend({ deck_id: id, chapter_ids: z.array(id) });
const cardRow = revision.extend({ deck_id: id, content: z.string(), grammar_version: uint });
const fileRow = item.extend({ mime: str, size: uint, url: str, expire_time: str });
const chapterList = z.object({
  chapters: z.array(chapterRow),
  chapterset: chapterSet.optional(),
  cards: z.array(cardRow).optional(),
});
const chapterQuery = { deck: id, updated_time: z.iso.datetime({ offset: true }).optional(), with_cards: opt };
const history = {
  deck: id,
  operation: z.enum(["CREATE", "EDIT", "DELETE", "RESTORE", "SORT", "PUSH", "PULL"]).optional(),
  object_class: z.enum(["DECK", "CARD", "CHAPTER", "CHAPTER_SET"]).optional(),
  limit: z.int().min(1).max(100).optional(),
  page_token: str.optional(),
};
const page = { next_page_token: z.string().optional() };
const ids = z
  .array(id)
  .min(1)
  .refine((values) => new Set(values).size === values.length);
const content = z
  .string()
  .min(1)
  .refine((v) => !!v.trim())
  .describe("GV3 卡片正文。挖空示例 [F#1#red]。保留换行，媒体使用真实文件 ID。");
const getDeck = async (t: Tools, deck: string, params: Data = {}) => {
  const result = await t.api.read(product, deckPath(deck), params, z.object({ deck: deckRow }));
  same(result.deck.id, deck);
  return result.deck;
};
const getCard = async (t: Tools, deck: string, card: string) => {
  const r = await t.api.read(product, deckPath(deck) + "/cards/" + card, {}, z.object({ card: cardRow }));
  same(r.card.deck_id, deck);
  same(r.card.id, card);
  return r.card;
};
const getChapter = async (t: Tools, deck: string, chapter: string) => {
  const r = await t.api.read(
    product,
    deckPath(deck) + "/chapters/" + chapter,
    {},
    z.object({ chapter: chapterRow }),
  );
  same(r.chapter.deck_id, deck);
  same(r.chapter.id, chapter);
  return r.chapter;
};

/** Keep pagination tied to the original deck, revision and filters across HTTP requests. */
export class Pages {
  private tokens = new Map<string, string>();
  async fetch<T extends Data>(path: string, params: Data, read: (args: Data) => Promise<T>) {
    const { page_token, ...filter } = params;
    const key = JSON.stringify([path, filter]);
    const active = typeof page_token === "string" && this.tokens.get(page_token) === key;
    const result = await read({ ...filter, limit: params.limit ?? 20, ...(active ? { page_token } : {}) });
    if (typeof result.next_page_token === "string" && result.next_page_token) {
      if (this.tokens.size >= 256) this.tokens.delete(this.tokens.keys().next().value!);
      this.tokens.set(result.next_page_token, key);
    }
    return page_token && !active
      ? { ...result, notice: "筛选条件已变化或游标失效，已从第一页开始。" }
      : result;
  }
}
export function registerMarkji(t: Tools, pages: Pages, maxBytes: number) {
  const read = <T>(path: string, args: Data, schema: z.ZodType<T>) => t.api.read(product, path, args, schema);
  t.add("list_markji_folders", "列出记忆卡分组", {}, () =>
    read("/decks/folders", {}, z.object({ folders: z.array(item) })),
  );
  t.add(
    "list_markji_decks",
    "分页查询本人自建牌组",
    { folder_id: id.optional(), offset: uint.optional(), limit: z.int().positive().optional() },
    async (a) => {
      const r = await read("/decks", a, z.object({ decks: z.array(deckRow), total: uint }));
      return r.total === 0 ? { ...r, notice: "尚无匹配牌组，请检查分组或先在 App 创建自建牌组" } : r;
    },
  );
  t.add(
    "get_markji_deck",
    "查询自建牌组详情，可带根牌组",
    { deck: id, with_root: opt },
    async ({ deck, ...params }) => ({ deck: await getDeck(t, deck, params) }),
  );
  t.add(
    "get_markji_history_summary",
    "自建牌组历史统计和可用筛选，需 Plus 与查看权限",
    { deck: id },
    ({ deck }) =>
      read(
        deckPath(deck) + "/history/summary",
        {},
        z.object({
          stats: z.looseObject({ deck_id: id, total_record_count: uint, total_version_count: uint }),
          filters: z.looseObject({ operations: z.array(z.unknown()), object_classes: z.array(z.unknown()) }),
        }),
      ),
  );
  t.add(
    "list_markji_versions",
    "自建牌组版本历史，筛选改变后重新翻页",
    { ...history, keyword: str.optional() },
    ({ deck, ...params }) => {
      const path = deckPath(deck) + "/history/versions";
      return pages.fetch(path, params, (args) =>
        read(path, args, z.object({ ...page, versions: z.array(z.looseObject({ deck_revision: uint })) })),
      );
    },
  );
  t.add(
    "list_markji_records",
    "查看指定版本的编辑记录，只读",
    { ...history, revision: uint },
    ({ deck, revision, ...params }) => {
      const path = deckPath(deck) + "/history/versions/" + revision + "/records";
      return pages.fetch(path, params, (args) =>
        read(
          path,
          args,
          z.object({ ...page, revision: uint, records: z.array(z.looseObject({ snapshot_id: id })) }),
        ),
      );
    },
  );
  t.add(
    "get_markji_record",
    "查看编辑记录的前后快照，不支持恢复",
    { deck: id, snapshot: id },
    ({ deck, snapshot }) =>
      read(
        deckPath(deck) + "/history/records/" + snapshot,
        {},
        z.object({ detail: z.looseObject({ snapshot_id: id, deck_id: id, operation: str }) }),
      ),
  );
  t.add("list_markji_chapters", "按更新时间获取记忆卡章节，可带卡片", chapterQuery, ({ deck, ...params }) =>
    read(deckPath(deck) + "/chapters", params, chapterList),
  );
  t.add(
    "get_markji_chapter",
    "查询指定章节，按更新时间过滤时可能无变化",
    { ...chapterQuery, chapter: id },
    async ({ deck, chapter, ...params }) => {
      const r = await read(
        deckPath(deck) + "/chapters/" + chapter,
        params,
        z.object({
          chapter: chapterRow.optional(),
          chapterset: chapterSet.optional(),
          cards: z.array(cardRow).optional(),
        }),
      );
      if (r.chapter) {
        same(r.chapter.deck_id, deck);
        same(r.chapter.id, chapter);
      } else check(params.updated_time, "未返回指定章节", Code.Bad);
      return r;
    },
  );
  t.add("get_markji_card", "查询指定记忆卡的正文、版本和媒体引用", { deck: id, card: id }, async (a) => ({
    card: await getCard(t, a.deck, a.card),
  }));
  t.add(
    "query_markji_files",
    "按 ID 列表查询文件和临时外链，expires 单位秒，默认 30 天",
    { ids, expires: z.int().positive().optional() },
    async (a) => {
      const r = await t.api.read(product, "/files/query", a, z.object({ files: z.array(fileRow) }), true);
      return { files: r.files.filter((f) => a.ids.includes(f.id)), size_unit: "KB (4KB 对齐)" };
    },
  );
  registerChapters(t);
  registerCards(t);
  registerUpload(t, maxBytes);
  t.executor(Target.Cards, "执行预览中的章节、卡片或媒体操作");
}

function registerChapters(t: Tools) {
  t.add(
    "preview_markji_chapter_change",
    "预览章节操作。CREATE 传 name 和可选 order，RENAME 传 chapter 和 name，SORT 传完整 chapter_ids。确认后执行。",
    {
      deck: id,
      action: z.enum(["CREATE", "RENAME", "SORT"]),
      chapter: id.optional(),
      chapter_ids: ids.optional(),
      name: str.optional(),
      order: uint.optional(),
    },
    async (a) => {
      const { deck, action } = a;
      const path = deckPath(deck) + "/chapters";
      check(
        action === "CREATE"
          ? a.name && !a.chapter && !a.chapter_ids
          : action === "SORT"
            ? a.chapter_ids && !a.name && !a.chapter && a.order === undefined
            : a.chapter && a.name && !a.chapter_ids && a.order === undefined,
        "章节操作字段冲突或缺失",
      );
      const state = async () => {
        const d = await getDeck(t, deck);
        const { chapterset: s, chapters } = await t.api.read(product, path, {}, chapterList);
        check(s && s.deck_id === deck, "缺少章节集或不属于目标牌组", Code.Bad);
        const current = chapters.find((c) => c.id === a.chapter);
        if (action === "SORT")
          check(
            isDeepStrictEqual([...s.chapter_ids].sort(), [...a.chapter_ids!].sort()),
            "请传入完整且无重复的章节顺序",
          );
        if (action === "RENAME") check(current && current.deck_id === deck, "找不到目标章节");
        if (a.order !== undefined) check(a.order <= s.chapter_ids.length, "插入位置超出范围");
        return { deck_name: d.name, is_private: d.is_private, chapterset: s, current };
      };
      const before = await state();
      return t.preview(Target.Cards, { ...a, ...before }, async () => {
        same(isDeepStrictEqual(before, await state()), true);
        if (action === "SORT") {
          const result = await t.api.write(
            product,
            path + "/sort",
            { deck, chapter_ids: a.chapter_ids, revision: before.chapterset.revision },
            z.object({ chapterset: chapterSet }),
          );
          if (
            result.chapterset.deck_id !== deck ||
            !isDeepStrictEqual(result.chapterset.chapter_ids, a.chapter_ids)
          )
            uncertain();
          return result;
        }
        const rename = action === "RENAME";
        const result = await t.api.write(
          product,
          path + (rename ? "/" + a.chapter : ""),
          {
            deck,
            name: a.name,
            ...(rename ? { chapter: a.chapter, revision: before.current!.revision } : { order: a.order }),
          },
          z.object({ chapter: chapterRow, chapterset: rename ? chapterSet.optional() : chapterSet }),
        );
        if (result.chapter.deck_id !== deck || (rename && result.chapter.id !== a.chapter)) uncertain();
        return result;
      });
    },
    Mode.Preview,
  );
}

function registerCards(t: Tools) {
  t.add(
    "preview_markji_card_change",
    "预览 GV3 卡片。CREATE 传 chapter 和 content，UPDATE 传 card 和完整 content，MOVE 传 chapter、card_ids、to_chapter_id。展示可见性与正文后确认。",
    {
      deck: id,
      action: z.enum(["CREATE", "UPDATE", "MOVE"]),
      chapter: id.optional(),
      card: id.optional(),
      card_ids: ids.optional(),
      to_chapter_id: id.optional(),
      order: uint.optional(),
      content: content.optional(),
    },
    async (a) => {
      const { deck, action, chapter, order, card_ids, to_chapter_id } = a;
      const move = action === "MOVE",
        update = action === "UPDATE";
      check(
        move
          ? chapter && card_ids && to_chapter_id && !a.card && !a.content
          : !to_chapter_id &&
              !card_ids &&
              a.content &&
              (update ? a.card && !chapter && order === undefined : chapter && !a.card),
        "卡片操作字段冲突或缺失",
      );
      const state = async () => {
        const d = await getDeck(t, deck);
        const info = { deck_name: d.name, is_private: d.is_private };
        if (update) return { ...info, original: await getCard(t, deck, a.card!) };
        const source = await getChapter(t, deck, chapter!);
        const dest = move && to_chapter_id !== chapter ? await getChapter(t, deck, to_chapter_id!) : source;
        if (move)
          check(
            card_ids!.every((k) => source.card_ids.includes(k)),
            "卡片不属于源章节",
          );
        if (order !== undefined) check(order <= dest.card_ids.length, "目标位置超出范围");
        return { ...info, source, destination: dest };
      };
      const before = await state();
      const card = { content: a.content, grammar_version: 3 };
      return t.preview(
        Target.Cards,
        { ...a, ...before, ...(!move ? { grammar_version: 3 } : {}) },
        async () => {
          // Card update has no conditional revision field. Re-read immediately before submission.
          same(isDeepStrictEqual(before, await state()), true);
          const path = deckPath(deck) + "/chapters/" + chapter + "/cards";
          if (move) {
            const result = await t.api.write(
              product,
              path + "/move",
              { deck, chapter, card_ids, to_chapter_id, order },
              z.object({ new_chapter: chapterRow, old_chapter: chapterRow }),
            );
            if (result.new_chapter.id !== to_chapter_id || result.old_chapter.id !== chapter) uncertain();
            return result;
          }
          const result = await t.api.write(
            product,
            update ? deckPath(deck) + "/cards/" + a.card : path,
            update ? { deck_id: deck, card_id: a.card, card } : { deck, chapter, card, order },
            z.object({ card: cardRow, chapter: update ? chapterRow.optional() : chapterRow }),
          );
          if (result.card.deck_id !== deck || (update && result.card.id !== a.card)) uncertain();
          return result;
        },
      );
    },
    Mode.Preview,
  );
}
function registerUpload(t: Tools, maxBytes: number) {
  t.add(
    "preview_markji_upload",
    "预览上传明确提供的文件字节，无法读取路径或 URL。展示名称、大小、摘要、目标，确认后上传。",
    {
      deck_id: id.optional(),
      filename: z
        .string()
        .min(1)
        .max(255)
        .regex(/^[^/\\\r\n\0]+$/),
      mime: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/),
      base64: z
        .string()
        .min(1)
        .max(4 * Math.ceil(maxBytes / 3))
        .base64(),
    },
    async (a) => {
      const bytes = Buffer.from(a.base64, "base64");
      check(bytes.length <= maxBytes && bytes.toString("base64") === a.base64, "文件超限或 Base64 编码无效");
      const deck = a.deck_id ? await getDeck(t, a.deck_id) : undefined;
      const { deck_id, filename, mime } = a;
      const file = new Blob([new Uint8Array(bytes)], { type: mime });
      return t.preview(
        Target.Cards,
        {
          deck_id,
          deck_name: deck?.name,
          is_private: deck?.is_private,
          filename,
          mime,
          bytes: file.size,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
        async () => {
          if (deck_id) same(isDeepStrictEqual(deck, await getDeck(t, deck_id)), true);
          const form = new FormData();
          if (deck_id) form.set("deck_id", deck_id);
          form.set("file", file, filename);
          return t.api.write(product, "/files", form, z.object({ file: fileRow }));
        },
      );
    },
    Mode.Preview,
  );
}
