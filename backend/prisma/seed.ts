import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is missing. Please configure it in the .env file.");
}

const adapter = new PrismaPg({ connectionString });
const prisma = new PrismaClient({ adapter });

const defaultCategories: Array<{
  name: string;
  type: "INCOME" | "EXPENSE";
}> = [
  { name: "Food & Dining", type: "EXPENSE" },
  { name: "Groceries", type: "EXPENSE" },
  { name: "Shopping", type: "EXPENSE" },
  { name: "Transportation", type: "EXPENSE" },
  { name: "Fuel", type: "EXPENSE" },
  { name: "Rent", type: "EXPENSE" },
  { name: "Bills & Utilities", type: "EXPENSE" },
  { name: "Healthcare", type: "EXPENSE" },
  { name: "Education", type: "EXPENSE" },
  { name: "Entertainment", type: "EXPENSE" },
  { name: "Travel", type: "EXPENSE" },
  { name: "Personal Care", type: "EXPENSE" },
  { name: "Home & Maintenance", type: "EXPENSE" },
  { name: "Insurance", type: "EXPENSE" },
  { name: "Cash", type: "EXPENSE" },
  { name: "Utilities", type: "EXPENSE" },
  { name: "Subscriptions", type: "EXPENSE" },
  { name: "Financial Charges", type: "EXPENSE" },
  { name: "Others", type: "EXPENSE" },
  { name: "Salary", type: "INCOME" },
  { name: "Business Income", type: "INCOME" },
  { name: "Freelance", type: "INCOME" },
  { name: "Interest", type: "INCOME" },
  { name: "Cashback & Rewards", type: "INCOME" },
  { name: "Rental Income", type: "INCOME" },
  { name: "Other Income", type: "INCOME" },
];

async function main(): Promise<void> {
  let createdCount = 0;

  for (const category of defaultCategories) {
    const existingCategory = await prisma.category.findFirst({
      where: {
        userId: null,
        name: category.name,
        type: category.type,
        isDefault: true,
      },
    });

    if (!existingCategory) {
      await prisma.category.create({
        data: {
          ...category,
          userId: null,
          isDefault: true,
        },
      });
      createdCount += 1;
    }
  }

  const totalCount = await prisma.category.count({
    where: { userId: null, isDefault: true },
  });

  console.log(`Default categories ready. Newly created: ${createdCount}. Total: ${totalCount}.`);
}

main()
  .catch((error: unknown) => {
    console.error("Failed to seed default categories:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
