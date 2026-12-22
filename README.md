# USA Anime Club

USA Anime Club is an anime-first live chat with Global Chat and user-created public or private Group Chats. It supports guest names, message history for 12 hours, image and GIF attachments, emoji reactions, spoiler marking, reporting, and shareable room links or IDs.

## Stack

- Static HTML, CSS, and vanilla JavaScript hosted by AWS Amplify Gen 3.
- API Gateway HTTP API and AWS Lambda handle guest sessions, room membership, messages, reactions, invites, and media access.
- AWS AppSync Events delivers new messages and reaction updates over WebSockets.
- DynamoDB stores users, rooms, membership, messages, presence, and reports. Message and media metadata expires after 12 hours; a scheduled sweep runs every minute, with DynamoDB TTL as backup.
- Private S3 stores images and GIFs. Upload and download links are short-lived and issued after room membership checks.

Guest sessions use signed random IDs, so people can pick a display name without an email or password. Names are unique. Private channel subscriptions are checked against room membership on the server.

## AWS backend

The preview backend template and Lambda source are in aws-backend. The stack creates a private media bucket, DynamoDB table, AppSync Events API, Lambda authorizer, HTTP API, scheduled expiry sweep, and a Secrets Manager signing key. Run scripts/deploy-chat-backend.ps1 from PowerShell to recreate or update the stack and refresh the Amplify preview environment variables.

The static site requires two public endpoint values in config.js or Amplify preview environment variables:

- USAA_CHAT_API_URL
- USAA_EVENTS_API_ID

Set USAA_AWS_REGION to ap-south-1 if needed. The build also reads these values from the local config.js file. Without them, the app stays disconnected and does not store pretend messages.

## Deploying the preview site

From this repository, AWS CLI v2 must be signed in to the account and region. Deploy the front end with the Amplify Gen 3 preview command:

    aws amplifygen3 deploy --region ap-south-1 --profile usaanimeclub

The command publishes the configured static build to the preview environment. The AWS chat backend is a separate CloudFormation stack named usaanimeclub-realtime-preview. Keep production deployment separate until preview has been reviewed.

## Product behavior

- Global Chat is open to all guests. The app offers three available name suggestions or accepts a name the user chooses.
- Members can create public or private groups, browse and join public groups, and share public room IDs or private invite links.
- Private invites expire after seven days and allow up to 50 uses.
- Messages support text, emojis, image and GIF uploads, reactions, spoiler marking, and community reports.
- Message reads hide content older than 12 hours. The scheduled sweep deletes expired message and media records, and DynamoDB TTL provides a second cleanup path.
- Images and GIFs are limited to PNG, JPEG, WebP, or GIF and 6 MB per file.
- Live room presence uses short-lived heartbeats; stale presence records stop counting after 90 seconds.

## Main files

- index.html, styles.css, app.js — chat interface
- aws-chat-client.js — browser API and AppSync Events adapter
- aws-backend/handler.py — HTTP API and chat logic
- aws-backend/authorizer.py — guest-token and room-membership checks for WebSockets
- aws-backend/template.json — preview AWS resources
- scripts/build-amplify.mjs — static Amplify build
- guides/index.html — user guide and blog

