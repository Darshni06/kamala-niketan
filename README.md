# Kamala Niketan: Student Progress Tracker

A full-stack school management system for a Montessori school in Trichy, replacing paper checklists with a digital tracker and AI-generated report cards.

**Live:** https://knms-checklist.vercel.app/ · Part of a connected set of four school tools

## The problem
The school (about 290 students, 20 teachers, 10 classes) tracked progress on paper. At the end of each term, teachers wrote narrative report cards by hand from weeks of notes. There was no central view, no history across years and no cross-class comparison.

## What it does
- Logs progress against the school's own 4-layer curriculum (Subject → Category → Skill → Activity) using M/A/R/P levels
- Separate dashboards for admins and teachers
- Six chart types for progress by student, class and skill
- Excel import for students and Excel export of progress
- Generates a narrative report card per student in about 30 seconds (estimated), down from hours at the end of term

## Key decisions
- **Built around the school's structures**, not a generic template. The curriculum changed from 2 to 4 layers during development, and the data model was migrated each time without losing records.
- **Moved from Firebase to Supabase** mid-project because the school did not want student data on Google. Supabase runs on PostgreSQL, which is portable and can be self-hosted.
- **Denormalised progress table** so charts, exports and report cards need no joins.
- **Privacy in prompts:** only a student's first name is sent to the AI model, alongside computed scores and teacher notes.

## Tech
React, Vite, Supabase (PostgreSQL), Recharts, SheetJS, Google Gemini 1.5 Flash, Vercel

## Run locally
```bash
git clone https://github.com/Darshni06/kamala-niketan
cd kamala-niketan
npm install
cp .env.example .env   # add your own Supabase and Gemini keys
npm run dev
```

## Status and limitations
In daily use at the school since July 2026 and still maintained. The 30-second report time is an estimate, not a measured benchmark.

## Related tools
[Materials Stock Tracker](https://github.com/Darshni06/knms-stock) · [Class Observation Portal](https://github.com/Darshni06/Class-observation) · [School Hub](https://github.com/Darshni06/kn-landing-page)
