"use server";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getCurrentDbUser } from "@/lib/auth";
import { sendCampaign } from "@/lib/promo";

async function mySalon() {
  const u = await getCurrentDbUser();
  if (!u) return null;
  return prisma.salon.findUnique({ where: { ownerId: u.id }, include: { owner: true } });
}
const clampPct = (n: number) => Math.min(90, Math.max(1, Math.round(n || 0)));
const cleanService = (s: string) => (s || "").trim().slice(0, 60) || "votre prochaine prestation";

export async function saveMonthly(form: FormData) {
  const salon = await mySalon(); if (!salon) return { error: "Session expirée." };
  const pct = clampPct(Number(form.get("pct")));
  const data = {
    discountPct: pct, code: `MERCI${pct}`, service: cleanService(String(form.get("service"))),
    dayOfMonth: Math.min(28, Math.max(1, Number(form.get("day")) || 1)),
    validDays: Math.min(60, Math.max(3, Number(form.get("valid")) || 14)),
    isActive: form.get("active") === "on",
  };
  const existing = await prisma.promoCampaign.findFirst({ where: { salonId: salon.id, kind: "MENSUELLE" } });
  if (existing) await prisma.promoCampaign.update({ where: { id: existing.id }, data });
  else await prisma.promoCampaign.create({ data: { ...data, salonId: salon.id, kind: "MENSUELLE" } });
  revalidatePath("/pro/promotions"); return { ok: data.isActive ? "Promo mensuelle enregistrée et activée." : "Promo mensuelle enregistrée (désactivée)." };
}

export async function schedulePromo(form: FormData) {
  const salon = await mySalon(); if (!salon) return { error: "Session expirée." };
  const pct = clampPct(Number(form.get("pct")));
  const send = new Date(`${form.get("sendDate")}T09:00:00`);
  const end = new Date(`${form.get("endDate")}T23:59:00`);
  if (isNaN(send.getTime()) || isNaN(end.getTime())) return { error: "Choisis la date d’envoi et la date limite." };
  if (end <= send) return { error: "La date limite doit être après la date d’envoi." };
  await prisma.promoCampaign.create({ data: { salonId: salon.id, kind: "PROGRAMMEE", discountPct: pct, code: `PROMO${pct}`, service: cleanService(String(form.get("service"))), sendDate: send, endDate: end } });
  revalidatePath("/pro/promotions"); return { ok: "Promo programmée !" };
}

export async function deletePromo(id: string) {
  const salon = await mySalon(); if (!salon) return { error: "Session expirée." };
  await prisma.promoCampaign.deleteMany({ where: { id, salonId: salon.id } });
  revalidatePath("/pro/promotions"); return { ok: "Promo supprimée." };
}

export async function sendTest(id: string, to?: string) {
  const salon = await mySalon(); if (!salon) return { error: "Session expirée." };
  const c = await prisma.promoCampaign.findFirst({ where: { id, salonId: salon.id } });
  if (!c) return { error: "Enregistre d’abord la promo." };
  const email = (to || "").trim() || salon.owner.email;
  if (!/^\S+@\S+\.\S+$/.test(email)) return { error: "Adresse email invalide." };
  const r = await sendCampaign(c.id, email);
  return r.error ? { error: r.error } : { ok: `Email de test envoyé à ${email}. Regarde aussi dans tes spams.` };
}

// Envoie tout de suite une promo programmée à toutes les clientes (sans attendre le cron)
export async function sendNow(id: string) {
  const salon = await mySalon(); if (!salon) return { error: "Session expirée." };
  const c = await prisma.promoCampaign.findFirst({ where: { id, salonId: salon.id } });
  if (!c) return { error: "Promo introuvable." };
  if (c.lastSentAt) return { error: "Cette promo a déjà été envoyée." };
  const r = await sendCampaign(c.id);
  revalidatePath("/pro/promotions");
  if (r.error && !r.sent) return { error: r.error };
  return { ok: `C’est parti ! ${r.sent} cliente${r.sent > 1 ? "s ont" : " a"} reçu la promo.` };
}

// Black Friday en un clic : -20 % sur toutes les prestations, valable jusqu'au 1er décembre, envoyé tout de suite à toutes les clientes
export async function launchBlackFriday() {
  const salon = await mySalon(); if (!salon) return { error: "Session expirée." };
  const already = await prisma.promoCampaign.findFirst({ where: { salonId: salon.id, code: { startsWith: "BLACKFRIDAY" }, lastSentAt: { not: null }, createdAt: { gte: new Date("2026-11-01") } } });
  if (already) return { error: "La promo Black Friday a déjà été envoyée à vos clientes." };
  const c = await prisma.promoCampaign.create({ data: {
    salonId: salon.id, kind: "PROGRAMMEE", discountPct: 20, code: "BLACKFRIDAY20", service: "toutes nos prestations",
    sendDate: new Date(), endDate: new Date("2026-12-01T23:59:00+01:00"),
  } });
  return sendNow(c.id);
}
