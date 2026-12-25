### Setup

* `npm install -g firebase-tools`
* `firebase login`
*  `firebase use --add` (or `firebase init functions` if creating new folder for new set of functions, in which case also run `npm i typescript@latest`)

### Updates

* `firebase use`
* Make changes
* `firebase deploy --only functions`

### Analytics and weekly report

The report runs at 9:00 AM Eastern Time (`America/Toronto`) each Monday and covers the
previous Monday through Sunday. Configure the Resend integration before
deploying:

* `firebase functions:secrets:set RESEND_API_KEY`
* `firebase functions:secrets:set ANALYTICS_EMAIL_TO`
* `firebase functions:secrets:set ANALYTICS_EMAIL_FROM`

`ANALYTICS_EMAIL_TO` may contain comma-separated recipients.
`ANALYTICS_EMAIL_FROM` must be a sender verified by Resend.

### Gentle drift nudges

`sendDriftNudges` runs daily at 11:00 AM Eastern Time
(`America/Toronto`). A group becomes eligible after six weeks without a
quorum-sized past hangout, unless it has an upcoming hangout or an active
date poll.

The function sends one push at a time to members whose per-group notification
preference is explicitly enabled. It starts with members who have never
organized a hangout, then rotates from least-recent to most-recent organizer
every three days. Server-only delivery state is stored under `analytics/`.