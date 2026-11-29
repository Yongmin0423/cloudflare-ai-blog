import { z } from "zod";
import {
  aiDraftRequestSchema,
  subscriptionProviderSchema,
} from "@cloudflare-ai-blog/shared";
import { getSettings, ManagementError } from "@cloudflare-ai-blog/database";
import { apiError, body, guard, json } from "@/lib/local-admin";
import { createHash, randomBytes } from "node:crypto";

const requestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("pair") }),
  z.strictObject({ action: z.literal("retry"), id: z.uuid() }),
  z.strictObject({
    action: z.literal("enqueue"),
    provider: subscriptionProviderSchema,
    model: z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/)
      .optional(),
    input: aiDraftRequestSchema
      .omit({ bodyModel: true, chatGptModel: true })
      .required({ subject: true }),
  }),
]);

export async function GET(request: Request) {
  try {
    const { db, blogId } = await guard(request);
    const { results } = await db
      .prepare(
        "SELECT id,provider,json_extract(input_json,'$.keyword') AS keyword,state,error,updated_at AS updatedAt FROM subscription_drafts WHERE blog_id=? AND json_extract(input_json,'$.kind') IS NULL ORDER BY updated_at DESC LIMIT 20",
      )
      .bind(blogId)
      .all();
    return json({ jobs: results });
  } catch (error) {
    return apiError(error);
  }
}
export async function POST(request: Request) {
  try {
    const { db, blogId } = await guard(request);
    const data = await body(request, requestSchema);
    if (data.action === "pair") {
      const key = randomBytes(32).toString("base64url");
      await db
        .prepare("UPDATE blogs SET draft_runner_key_hash=? WHERE id=?")
        .bind(createHash("sha256").update(key).digest("hex"), blogId)
        .run();
      return json({ key });
    }
    if (data.action === "retry") {
      // 맥 실행기가 작성 중(writing)인 작업을 바로 다시 넣으면 claim이 지워져,
      // 이미 작성한 결과를 보낼 수 없게 된다. writing은 30분, saving은 5분 넘게
      // 멈춘 경우에만 다시 넣는다. 화면의 stale 기준과 같다.
      const now = Date.now();
      const result = await db
        .prepare(
          "UPDATE subscription_drafts SET state='queued',claim=NULL,error=NULL,updated_at=? WHERE blog_id=? AND id=? AND (state='failed' OR (state='writing' AND updated_at<?) OR (state='saving' AND updated_at<?))",
        )
        .bind(now, blogId, data.id, now - 30 * 60_000, now - 5 * 60_000)
        .run();
      if (!result.meta.changes)
        throw new ManagementError(
          409,
          "다시 요청할 수 없는 작업이에요. 맥에서 작성 중이면 Claude Code 세션을 종료할 때 자동으로 전송돼요.",
        );
      return json({ ok: true });
    }
    const { settings } = await getSettings(db, blogId);
    const { name, topic, language, tone, rules, audience, avoid } = settings;
    await db
      .prepare(
        "INSERT INTO subscription_drafts(blog_id,id,provider,input_json,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(blog_id,id) DO NOTHING",
      )
      .bind(
        blogId,
        data.input.requestId,
        data.provider,
        JSON.stringify({
          ...data.input,
          model: data.model,
          writing: { name, topic, language, tone, rules, audience, avoid },
        }),
        Date.now(),
      )
      .run();
    return json({ id: data.input.requestId });
  } catch (error) {
    return apiError(error);
  }
}
