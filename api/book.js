// Env vars: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, OWNER_EMAIL, optional NOTIFY_EMAIL
// Books the training on YOUR Google Calendar, invites the client, and emails you the details.
import { google } from "googleapis";

// Keep these in sync with CONFIG in index.html
const ALLOWED = ["2026-12-22", "2026-12-23", "2026-12-24"];
const PLANS = { one: { days: 1, hours: 4, last: "13:00" }, two: { days: 2, hours: 2, last: "15:00" } };
const PRICE = { adult: 5000, student: 3000 }; // per person, for the whole training
const clean = (v, n = 300) => String(v || "").replace(/[\r\n]+/g, " ").trim().slice(0, n);

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const b = req.body || {};
  const name = clean(b.name, 80), email = clean(b.email, 120), phone = clean(b.phone, 30), time = clean(b.time, 5);
  const plan = PLANS[b.plan];
  const dates = Array.isArray(b.dates) ? b.dates.map(d => clean(d, 10)) : [];
  const ok = plan && name && /^\S+@\S+\.\S+$/.test(email) && dates.length === plan.days && dates.every(d => ALLOWED.includes(d)) &&
    (plan.days === 1 || ALLOWED.indexOf(dates[1]) === ALLOWED.indexOf(dates[0]) + 1) &&
    /^\d\d:(00|30)$/.test(time) && time >= "10:00" && time <= plan.last;
  if (dates.some(d => d >= "2026-12-25" && d <= "2027-01-05")) return res.status(400).json({ error: "Private bookings are closed from 25 December to 5 January." });
  if (!ok) return res.status(400).json({ error: "Please check your name, email, dates and start time." });

  const missing = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN", "OWNER_EMAIL"].filter(k => !process.env[k]);
  if (missing.length) { console.error("Missing env vars:", missing.join(", ")); return res.status(503).json({ error: "Booking is not connected to the calendar yet. Please send your details on WhatsApp." }); }

  const family = (Array.isArray(b.family) ? b.family : []).slice(0, 12).map(f => ({ name: clean(f.name, 80), phone: clean(f.phone, 30), type: f.type === "student" ? "student" : "adult" })).filter(f => f.name);
  const adults = 1 + family.filter(f => f.type === "adult").length, kids = family.filter(f => f.type === "student").length;
  const total = adults * PRICE.adult + kids * PRICE.student;
  const goals = (Array.isArray(b.goals) ? b.goals : []).slice(0, 10).map(g => clean(g, 60));
  const field = clean(b.field, 120), learn = clean(b.learn, 800), create = clean(b.create, 800);
  const famText = family.map(f => `- ${f.name} (${f.type === "student" ? "student 12+" : "adult"})${f.phone ? " " + f.phone : ""}`).join("\n") || "None added";

  const auth = new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET);
  auth.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
  const cal = google.calendar({ version: "v3", auth });
  const slots = dates.map(d => { const s = new Date(`${d}T${time}:00+01:00`); return [s, new Date(s.getTime() + plan.hours * 3600000)]; });

  try {
    for (const [s, e] of slots) {
      const fb = await cal.freebusy.query({ requestBody: { timeMin: s.toISOString(), timeMax: e.toISOString(), items: [{ id: "primary" }] } });
      if (fb.data.calendars.primary.busy.length) return res.status(409).json({ error: "That time is already taken. Please pick another date or start time." });
    }
    const details = `Client: ${name}\nEmail: ${email}\nPhone: ${phone || "-"}\n\nAttendees (${adults} adult, ${kids} student):\n${famText}\n\nTotal: ${total}\n\nWork/field: ${field || "-"}\nWants AI for: ${goals.join(", ") || "-"}\n\nWants to learn:\n${learn || "-"}\n\nWants to create in the next year:\n${create || "-"}`;
    let meet;
    for (const [n, [start, end]] of slots.entries()) {
      const ev = await cal.events.insert({
        calendarId: "primary", sendUpdates: "all", conferenceDataVersion: 1,
        requestBody: {
          summary: `EDTEIN Private AI Training${slots.length > 1 ? ` (Day ${n + 1} of ${slots.length})` : ""}: ${name}`,
          description: details,
          start: { dateTime: start.toISOString(), timeZone: "Africa/Lagos" },
          end: { dateTime: end.toISOString(), timeZone: "Africa/Lagos" },
          attendees: [{ email }, { email: process.env.OWNER_EMAIL }],
          conferenceData: { createRequest: { requestId: `ai-${Date.now()}-${n}`, conferenceSolutionKey: { type: "hangoutsMeet" } } },
          reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 60 }, { method: "email", minutes: 1440 }] }
        }
      });
      meet = meet || ev.data.hangoutLink;
    }
    try { // email YOU the booking (needs gmail.send scope)
      const gmail = google.gmail({ version: "v1", auth });
      const when = slots.map(([s], i) => `Day ${i + 1}: ${s.toLocaleString("en-NG", { dateStyle: "full", timeStyle: "short", timeZone: "Africa/Lagos" })}`).join("\n");
      const text = `New private AI training booking\n\n${when}\n(${plan.hours} hours${slots.length > 1 ? " each day" : ""})\n\n${details}\n`;
      const subject = "=?UTF-8?B?" + Buffer.from(`New AI training booking: ${name}`).toString("base64") + "?=";
      const raw = Buffer.from([`To: ${process.env.NOTIFY_EMAIL || process.env.OWNER_EMAIL}`, `Subject: ${subject}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "", text].join("\r\n")).toString("base64url");
      await gmail.users.messages.send({ userId: "me", requestBody: { raw } });
    } catch (mailErr) { console.error("Owner email failed", mailErr); }
    return res.status(200).json({ ok: true, meet, total });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "Could not reach the calendar. Please use the WhatsApp button to book." });
  }
}
