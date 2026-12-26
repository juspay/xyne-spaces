import { prisma } from "../db.js";
import { decryptToken, makeToken, sharePath, upsertDesignShare } from "../routes/design-shares.js";

/**
 * Point a conversation's share at a run's new file, as its owner left it: a live share keeps its
 * expiry, and a revoked or expired one stays closed (`sharePath` null) until the owner shares again.
 */
export async function refreshDesignShare(
  params: Omit<Parameters<typeof upsertDesignShare>[0], "expiresAt" | "kind">,
): Promise<{ id: string; sharePath: string | null; linkChanged: boolean }> {
  const { ownerUserId, conversationId, attachmentId } = params;
  const existing = await prisma.designArtifactShare.findUnique({
    where: { ownerUserId_conversationId: { ownerUserId, conversationId } },
  });
  if (!existing) return upsertDesignShare({ ...params, expiresAt: null });
  // A link that can't be read any more is replaced.
  let token: string;
  let renewed: object = {};
  try {
    token = decryptToken(existing);
  } catch {
    const { raw, hash, ciphertext, iv, authTag } = makeToken();
    token = raw;
    renewed = { tokenHash: hash, tokenCiphertext: ciphertext, tokenIv: iv, tokenAuthTag: authTag };
  }
  // Only while it is still live under that link: the owner may close or share it again meanwhile.
  const { count } = await prisma.designArtifactShare.updateMany({
    where: { id: existing.id, tokenHash: existing.tokenHash, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    data: { attachmentId, title: params.title.slice(0, 160) || "Untitled design", kind: "design", ...renewed },
  });
  return { id: existing.id, sharePath: count ? sharePath(token) : null, linkChanged: count > 0 && "tokenHash" in renewed };
}
