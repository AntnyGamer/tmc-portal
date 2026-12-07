'use strict';

const schema=
 "CREATE TABLE IF NOT EXISTS newsletter_consent ("+
 " email VARCHAR(254) PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('subscribed','unsubscribed','suppressed')),"+
 " source TEXT NOT NULL, recorded_at TIMESTAMPTZ NOT NULL, application_id UUID REFERENCES membership_applications(id) ON DELETE SET NULL"+
 " );";

const independentContacts=(env=process.env)=>env.TMC_WEBSITE_CONTACTS_MODE==='portal';

async function recordApplicationConsent(db, application){
 if(application.details.newsletter!==true)return;
 await db.query(
  "INSERT INTO newsletter_consent(email,status,source,recorded_at,application_id) VALUES ($1,'subscribed','verified_membership_application',$2,$3) "+
  "ON CONFLICT(email) DO UPDATE SET source=EXCLUDED.source,recorded_at=EXCLUDED.recorded_at,application_id=EXCLUDED.application_id "+
  "WHERE newsletter_consent.status='subscribed' AND newsletter_consent.recorded_at<EXCLUDED.recorded_at",
  [application.email,application.submitted_at,application.id]
 );
}

module.exports={schema,independentContacts,recordApplicationConsent};
