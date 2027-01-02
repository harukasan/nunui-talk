import { AdminController } from "./admin";
import { type DashboardRoute, to } from "./controller";
import { ConversationController } from "./conversation";
import { SkillCodingJobsController } from "./skill-coding-jobs";
import { SkillsController } from "./skills";
import { SpeakerIdentificationController } from "./speaker-identification";
import { VerseController } from "./verse";
import { VerseConnectController } from "./verse-connect";
import { VerseConnectionsController } from "./verse-connections";
import { VersePublishController } from "./verse-publish";

// The pages and data of the dashboard, behind Cloudflare Access.
export const DASHBOARD_ROUTES: Record<string, DashboardRoute> = {
  "GET /": () => new Response(null, { status: 302, headers: { location: "/dashboard" } }),
  "GET /dashboard": to(ConversationController, "index"),
  "GET /dashboard/ws": to(ConversationController, "live"),
  "GET /dashboard/events": to(ConversationController, "events"),
  "POST /dashboard/clear": to(ConversationController, "clear"),

  "GET /dashboard/admin": to(AdminController, "index"),
  "GET /dashboard/admin/events": to(AdminController, "events"),
  "GET /dashboard/admin/stats": to(AdminController, "stats"),
  "GET /dashboard/admin/skill-coding": to(AdminController, "skillCoding"),
  "POST /dashboard/admin/delete": to(AdminController, "deleteEvents"),

  "GET /dashboard/skills": to(SkillsController, "index"),
  "GET /dashboard/skills/list": to(SkillsController, "list"),
  "GET /dashboard/skills/versions": to(SkillsController, "versions"),
  "GET /dashboard/skills/version": to(SkillsController, "version"),
  "POST /dashboard/skills/save": to(SkillsController, "save"),
  "POST /dashboard/skills/try": to(SkillsController, "tryOut"),
  "POST /dashboard/skills/state": to(SkillsController, "changeState"),
  "POST /dashboard/skills/rollback": to(SkillsController, "rollback"),
  "POST /dashboard/skills/delete": to(SkillsController, "delete"),
  "POST /dashboard/skills/restore": to(SkillsController, "restore"),

  "GET /dashboard/skills/coding-jobs": to(SkillCodingJobsController, "index"),
  "GET /dashboard/skills/coding-jobs/prompt": to(SkillCodingJobsController, "prompt"),
  "GET /dashboard/skills/coding-jobs/progress": to(SkillCodingJobsController, "progress"),
  "POST /dashboard/skills/coding-jobs/stop": to(SkillCodingJobsController, "stop"),

  "GET /dashboard/speaker-identification": to(SpeakerIdentificationController, "index"),
  "GET /dashboard/speaker-identification/people": to(SpeakerIdentificationController, "people"),
  "GET /dashboard/speaker-identification/nuis": to(SpeakerIdentificationController, "nuis"),
  "GET /dashboard/speaker-identification/talks": to(SpeakerIdentificationController, "talks"),
  "POST /dashboard/speaker-identification/register": to(SpeakerIdentificationController, "register"),
  "POST /dashboard/speaker-identification/add-voices": to(SpeakerIdentificationController, "addVoices"),
  "POST /dashboard/speaker-identification/stop": to(SpeakerIdentificationController, "stop"),
  "POST /dashboard/speaker-identification/owner": to(SpeakerIdentificationController, "setOwner"),
  "POST /dashboard/speaker-identification/delete": to(SpeakerIdentificationController, "delete"),

  "GET /dashboard/verse": to(VerseController, "index"),
  "GET /dashboard/verse/timeline": to(VerseController, "timeline"),
  "GET /dashboard/verse/latest": to(VerseController, "latest"),
  "POST /dashboard/verse/write": to(VerseController, "write"),
  "POST /dashboard/verse/read": to(VerseController, "markRead"),
  "POST /dashboard/verse/delete": to(VerseController, "delete"),

  "GET /dashboard/verse/publish": to(VersePublishController, "index"),
  "GET /dashboard/verse/publish/thread": to(VersePublishController, "thread"),
  "POST /dashboard/verse/publish": to(VersePublishController, "publish"),
  "POST /dashboard/verse/unpublish": to(VersePublishController, "unpublish"),

  "GET /dashboard/verse/connections": to(VerseConnectionsController, "index"),
  "GET /dashboard/verse/connections/list": to(VerseConnectionsController, "list"),
  "POST /dashboard/verse/connections/disconnect": to(VerseConnectionsController, "disconnect"),

  "GET /dashboard/verse/connect": to(VerseConnectController, "index"),
  "POST /dashboard/verse/connect": to(VerseConnectController, "decide"),
};
