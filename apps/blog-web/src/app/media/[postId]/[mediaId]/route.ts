import { readPublishedMedia } from "@cloudflare-ai-blog/database/public-blog";
import { coverMediaIdSchema } from "@cloudflare-ai-blog/shared";
import { getPublicBindings } from "@/lib/public-blog";
import { mediaNotFound, servePublicMedia } from "@/lib/public-media";

// 글의 대표 이미지와 본문 이미지(/media/[postId]/[mediaId])를 내려주는 라우트.
export async function GET(
  // 브라우저의 재검증 헤더(If-None-Match)를 servePublicMedia에 넘기기 위해 사용한다.
  request: Request,
  { params }: { params: Promise<{ postId: string; mediaId: string }> },
) {
  const { postId, mediaId } = await params;
  if (
    !coverMediaIdSchema.safeParse(postId).success ||
    !coverMediaIdSchema.safeParse(mediaId).success
  ) {
    return mediaNotFound();
  }
  const { db, blogId, bucket } = await getPublicBindings();
  // 발행 상태를 먼저 확인한다. 발행이 취소된 글이면 media가 null → 404.
  // 이 확인이 매 요청마다 실행되므로, 이미지를 브라우저에 캐시해도 취소된 이미지는 보이지 않는다.
  const media = await readPublishedMedia(db, blogId, postId, mediaId);
  // 공개 중이면 200(본문) 또는 304(브라우저 캐시 그대로 사용)로 응답한다.
  return servePublicMedia(request, bucket, media);
}
