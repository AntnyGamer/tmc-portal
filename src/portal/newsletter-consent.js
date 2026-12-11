'use strict';

const schema=
 "CREATE TABLE IF NOT EXISTS newsletter_consent ("+
 " email VARCHAR(254) PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('subscribed','unsubscribed','suppressed')),"+
 " source TEXT NOT NULL, recorded_at TIMESTAMPTZ NOT NULL, application_id UUID REFERENCES membership_applications(id) ON DELETE SET NULL"+
 " ); CREATE INDEX IF NOT EXISTS newsletter_consent_normalized ON newsletter_consent(lower(email),status);";

const independentContacts=(env=process.env)=>env.TMC_WEBSITE_CONTACTS_MODE==='portal';

async function recordApplicationConsent(db, application){
 if(application.details.newsletter!==true)return false;
 const values=[application.email,application.submitted_at,application.id];
 const {rows}=await db.query(
  "INSERT INTO newsletter_consent(email,status,source,recorded_at,application_id) VALUES ($1,'subscribed','verified_membership_application',$2,$3) "+
  "ON CONFLICT(email) DO NOTHING RETURNING status",values
 );
 if(rows.length)return true;
 await db.query(
  "UPDATE newsletter_consent SET source='verified_membership_application',recorded_at=$2,application_id=$3 "+
  "WHERE email=$1 AND status='subscribed' AND recorded_at<$2",values
 );
 return false;
}

module.exports={schema,independentContacts,recordApplicationConsent};
