'use strict';
// Historical associations are retained for referrals and account recovery.
const schema=`
 CREATE TABLE IF NOT EXISTS wix_member_provisioning (
  wix_id UUID PRIMARY KEY,
  person_id BIGINT UNIQUE REFERENCES people(id) ON DELETE SET NULL,
  referral_code VARCHAR(8),
  email VARCHAR(254) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  sent_at TIMESTAMPTZ
 );
`;

module.exports={schema};
