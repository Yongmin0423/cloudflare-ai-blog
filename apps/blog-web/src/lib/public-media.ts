import "server-only";

// 404 등 "보여줄 이미지가 없음" 응답: 브라우저에 저장하지 않는다.
const noStore = { "Cache-Control": "no-store" };

// 공개 이미지 응답: 브라우저에 저장은 하되, 쓸 때마다 서버에 다시 확인(재검증)하게 한다.
// max-age를 주지 않는 이유: 발행을 취소한 글의 이미지가 캐시에서 계속 보이면 안 되기 때문이다.
// 매 요청이 라우트의 발행 상태 확인(readPublishedMedia 등)을 거치므로, 취소된 이미지는 404가 된다.
const revalidate = { "Cache-Control": "no-cache" };

export function mediaNotFound() {
  return new Response(null, { status: 404, headers: noStore });
}

/**
 * 발행 상태 확인을 통과한 이미지를 R2에서 꺼내 응답한다.
 * - 처음 요청: 200 + 이미지 본문 + ETag
 * - 다시 요청(브라우저가 If-None-Match로 ETag를 보냄)하고 이미지가 그대로면: 304, 본문 없음
 */
export async function servePublicMedia(
  // 브라우저가 보낸 조건부 요청 헤더(If-None-Match)를 R2에 넘기기 위해 받는다.
  request: Request,
  bucket: CloudflareEnv["BLOG_MEDIA"] | undefined,
  media: { key: string; mimeType: string } | null,
) {
  if (!media) return mediaNotFound();
  if (!bucket) throw new Error("R2 binding BLOG_MEDIA is unavailable");

  // onlyIf에 요청 헤더를 넘기면 R2가 If-None-Match를 직접 비교한다.
  // ETag가 같으면 본문(body) 없이 메타데이터만 돌려준다.
  const object = await bucket.get(media.key, { onlyIf: request.headers });
  if (!object) return mediaNotFound();

  // 200과 304 모두에 붙는 공통 헤더.
  // ETag(httpEtag는 따옴표가 포함된 형식)가 있어야 브라우저가 다음 요청에 If-None-Match를 보낸다.
  const headers = {
    ...revalidate,
    ETag: object.httpEtag,
    "X-Content-Type-Options": "nosniff",
  };

  // body가 없음 = 브라우저가 가진 이미지와 같음 → 304로 본문 전송을 생략한다.
  // (If-Match 등 다른 조건 실패도 여기로 오지만, 브라우저의 이미지 요청은 If-None-Match만 보낸다.)
  if (!("body" in object)) return new Response(null, { status: 304, headers });

  // 처음 요청이거나 이미지가 바뀐 경우: 본문과 함께 200.
  return new Response(object.body, {
    headers: {
      ...headers,
      "Content-Type": media.mimeType,
      "Content-Length": String(object.size),
    },
  });
}
