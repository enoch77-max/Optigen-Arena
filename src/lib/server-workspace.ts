import { db } from "@/db";
import { prescriptionQueue, workspaceSettings } from "@/db/schema";
import { SAMPLE_PRESCRIPTION, type Prescription } from "@/lib/prescriptions";

export function prescriptionToRow(prescription: Prescription, isSample = false) {
  return {
    rightSph: prescription.right.sph,
    rightCyl: prescription.right.cyl,
    rightAxis: prescription.right.axis,
    leftSph: prescription.left.sph,
    leftCyl: prescription.left.cyl,
    leftAxis: prescription.left.axis,
    pd: prescription.pd,
    isSample,
  };
}

export function rowToPrescription(row: typeof prescriptionQueue.$inferSelect): Prescription {
  return {
    right: { sph: row.rightSph, cyl: row.rightCyl, axis: row.rightAxis },
    left: { sph: row.leftSph, cyl: row.leftCyl, axis: row.leftAxis },
    pd: row.pd,
  };
}

export async function ensureWorkspace() {
  if (!db) return null;
  await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(workspaceSettings)
      .values({ id: 1 })
      .onConflictDoNothing()
      .returning({ id: workspaceSettings.id });
    if (inserted.length) {
      await tx.insert(prescriptionQueue).values(prescriptionToRow(SAMPLE_PRESCRIPTION, true));
    }
  });
  return db;
}
