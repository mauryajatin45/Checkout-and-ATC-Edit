import prisma from "../db.server";
import { SPLIT_SETTLE_MS } from "./experiments.shared";

/** Visitors per group who came after the traffic shares were changed. */
export async function visitorsSince(experimentId: string, arms: string[], changedAt: Date) {
  const rows = await prisma.experimentVisitor.groupBy({
    by: ["variant"],
    where: { experimentId, createdAt: { gte: new Date(changedAt.getTime() + SPLIT_SETTLE_MS) } },
    _count: { _all: true },
  });
  return arms.map((a) => rows.find((r) => r.variant === a)?._count._all || 0);
}
