'use strict';
const membershipToken=location.hash.slice(1);
if(/^[0-9a-f-]{36}\.[0-9a-f]{64}$/.test(membershipToken)){
 document.querySelector('input[name=token]').value=membershipToken;
 document.querySelector('button[type=submit]').disabled=false;
}else{
 document.getElementById('verificationInstructions').textContent='Open the full verification link from your email.';
}
