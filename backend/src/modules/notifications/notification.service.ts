import { prisma } from "../../config/database.js";

export async function createNotification(input: {
  userId: string;
  type: string;
  title: string;
  message: string;
  link?: string;
  idempotencyKey?: string;
}): Promise<void> {
  try {
    await prisma.notification.create({
      data: {
        userId: input.userId,
        type: input.type,
        title: input.title,
        message: input.message,
        link: input.link ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
      },
    });
  } catch (error) {
    // A repeated queue delivery should not create duplicate status notifications.
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") return;
    throw error;
  }
}
