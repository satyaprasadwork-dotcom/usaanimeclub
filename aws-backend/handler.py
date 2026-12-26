import base64
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import time
import uuid
from datetime import datetime, timezone
from urllib.parse import unquote, urlencode, urlparse

import boto3
from boto3.dynamodb.conditions import Attr, Key
from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.exceptions import ClientError

log = logging.getLogger()
log.setLevel(logging.INFO)

ddb = boto3.resource("dynamodb")
table = ddb.Table(os.environ["CHAT_TABLE"])
s3 = boto3.client("s3")
session_secret = None
moderator_secret = None
GLOBAL_MESSAGE_TTL = 12 * 60 * 60
GROUP_MESSAGE_TTL = 24 * 60 * 60
GROUP_ROOM_TTL = 24 * 60 * 60
REPORT_TTL = 30 * 24 * 60 * 60
PRESENCE_TTL = 90
ALLOWED_LINK_HOST = "usaanimeclub.com"
_EXTERNAL_LINK_PATTERN = re.compile(
    r"(?i)(?<![\w@.-])(?:(?:https?|hxxps?)://|www\.)[^\s<>{}\"']+"
    r"|(?<![\w@.-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d{1,5})?(?:/[^\s<>{}\"']*)?"
)
_PROMOTIONAL_MESSAGE_PATTERNS = (
    re.compile(
        r"\b(?:join|check out|visit|support|buy from)\s+(?:my|our)\s+"
        r"(?:discord|server|channel|shop|store|patreon|ko-?fi|twitch|youtube|tiktok|instagram)\b",
        re.IGNORECASE
    ),
    re.compile(
        r"\b(?:follow|subscribe)\s+(?:me|us)\s+on\s+"
        r"(?:instagram|youtube|tiktok|twitch|x|twitter|discord|patreon)\b",
        re.IGNORECASE
    ),
    re.compile(
        r"\b(?:promo(?:tional)?\s+code|discount\s+code|coupon\s+code|affiliate\s+(?:link|code|offer)|"
        r"sponsored\s+(?:post|content)|paid promotion|limited[\s-]time offer|special offer|"
        r"commissions?\s+(?:are\s+)?open|orders?\s+open|(?:buy|shop|order) now)\b",
        re.IGNORECASE
    ),
    re.compile(
        r"\b(?:dm|message)\s+me\s+(?:for\s+(?:prices|orders|commissions)|to\s+order)\b",
        re.IGNORECASE
    ),
    re.compile(
        r"\b(?:selling|buy|order)\s+(?:my|our)\s+(?:merch|art|prints?|products?|commissions?)\b",
        re.IGNORECASE
    ),
)


def message_moderation_reason(body):
    normalized = re.sub(r"(?i)\bhxxp(s?)://", r"http\1://", body)
    normalized = re.sub(
        r"(?i)(?:\[\s*(?:\.|dot)\s*\]|\(\s*(?:\.|dot)\s*\))",
        ".",
        normalized
    )
    for match in _EXTERNAL_LINK_PATTERN.finditer(normalized):
        candidate = match.group(0).rstrip(".,!?;:)]}")
        parsed = urlparse(candidate if "://" in candidate else f"//{candidate}")
        host = (parsed.hostname or "").rstrip(".").casefold()
        if not host or (host != ALLOWED_LINK_HOST and not host.endswith(f".{ALLOWED_LINK_HOST}")):
            return "External links aren't allowed. USA Anime Club room and invite links are okay."
    if any(pattern.search(body) for pattern in _PROMOTIONAL_MESSAGE_PATTERNS):
        return "Promotional messages aren't allowed in chat."
    return None


def message_ttl_for_room(room_id):
    return GLOBAL_MESSAGE_TTL if str(room_id) == "global" else GROUP_MESSAGE_TTL


def room_expiry_timestamp(room):
    if not room or str(room.get("id", "")) == "global":
        return None
    expires_at = room.get("room_expires_at", room.get("expires_at"))
    if expires_at is not None:
        try:
            return int(expires_at)
        except (TypeError, ValueError):
            return 0
    created_at = room.get("created_at")
    try:
        created = datetime.fromisoformat(str(created_at).replace("Z", "+00:00"))
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        return int(created.timestamp()) + GROUP_ROOM_TTL
    except (TypeError, ValueError, OverflowError):
        return 0


def room_is_active(room, now=None):
    if not room:
        return False
    if str(room.get("id", "")) == "global":
        return True
    return room_expiry_timestamp(room) > int(time.time() if now is None else now)


def media_expiry_timestamp(media):
    try:
        return int(media.get("media_expires_at", media.get("expires_at", 0)))
    except (AttributeError, TypeError, ValueError):
        return 0
ALLOWED_MEDIA = {"image/png", "image/jpeg", "image/webp", "image/gif"}
NAME_PARTS = [
    "Aki", "Akira", "Anzu", "Chibi", "Hana", "Hikari", "Hoshi", "Kaiju",
    "Kitsune", "Kumo", "Mochi", "Neko", "Onigiri", "Pocky", "Ramen",
    "Sakura", "Senpai", "Shinobi", "Sora", "Tenshi", "Yuki", "Zoro"
]


class ChatError(Exception):
    def __init__(self, message, status=400):
        self.message = message
        self.status = status


def is_conditional_failure(error):
    return (
        isinstance(error, ClientError)
        and error.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException"
    )


def response(status, body=None):
    return {
        "statusCode": status,
        "headers": {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "access-control-allow-origin": "https://usaanimeclub.com",
            "access-control-allow-credentials": "true",
            "access-control-allow-headers": "authorization,content-type,x-moderator-key",
            "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS"
        },
        "body": "" if body is None else json.dumps(body, separators=(",", ":"), default=str)
    }


def get_secret():
    global session_secret
    if session_secret is None:
        value = boto3.client("secretsmanager").get_secret_value(
            SecretId=os.environ["SESSION_SECRET_ARN"]
        )["SecretString"]
        session_secret = value.encode("utf-8")
    return session_secret


def get_moderator_secret():
    global moderator_secret
    if moderator_secret is None:
        value = boto3.client("secretsmanager").get_secret_value(
            SecretId=os.environ["MODERATOR_SECRET_ARN"]
        )["SecretString"]
        moderator_secret = value.encode("utf-8")
    return moderator_secret


def issue_token(user_id):
    stamp = str(int(time.time()))
    raw = f"{user_id}.{stamp}"
    signature = hmac.new(get_secret(), raw.encode(), hashlib.sha256).hexdigest()
    return f"{raw}.{signature}"


def token_user(token):
    try:
        user_id, stamp, signature = token.split(".", 2)
        raw = f"{user_id}.{stamp}"
        expected = hmac.new(get_secret(), raw.encode(), hashlib.sha256).hexdigest()
        age = int(time.time()) - int(stamp)
        if not hmac.compare_digest(signature, expected) or age < 0 or age > 60 * 60 * 24 * 365:
            return None
        uuid.UUID(user_id)
        return user_id
    except Exception:
        return None


def app_user(event):
    headers = event.get("headers") or {}
    token = headers.get("authorization") or headers.get("Authorization") or ""
    user_id = token_user(token.removeprefix("Bearer ").strip())
    if not user_id:
        raise ChatError("Your chat session expired. Refresh the page and choose your name again.", 401)
    return user_id


def room_item(room_id):
    result = table.get_item(Key={"pk": f"ROOM#{room_id}", "sk": "META"}, ConsistentRead=True)
    room = result.get("Item")
    return room if room_is_active(room) else None


def member_item(room_id, user_id):
    return table.get_item(Key={"pk": f"ROOM#{room_id}", "sk": f"MEMBER#{user_id}"}).get("Item")


def require_member(room_id, user_id):
    room = room_item(room_id)
    if not room or not member_item(room_id, user_id):
        raise ChatError("You are not a member of that group.", 403)
    return room


def profile_item(user_id):
    return table.get_item(Key={"pk": f"USER#{user_id}", "sk": "PROFILE"}).get("Item")


def require_profile(user_id):
    profile = profile_item(user_id)
    if not profile:
        raise ChatError("Choose a display name before chatting.", 403)
    return profile


def ensure_global_room():
    now = datetime.now(timezone.utc).isoformat()
    try:
        table.put_item(
            Item={
                "pk": "ROOM#global", "sk": "META", "gsi1pk": "ROOMS",
                "gsi1sk": "0000-01-01T00:00:00+00:00", "entity": "room",
                "id": "global", "slug": "global", "name": "Global Chat",
                "description": "The big anime lounge. Everyone is welcome.",
                "topic": "Anime", "visibility": "public", "created_by": "system",
                "created_at": now, "is_main": True
            },
            ConditionExpression="attribute_not_exists(pk)"
        )
    except ClientError as exc:
        if not is_conditional_failure(exc):
            raise


def query_all_rooms():
    items, start = [], None
    while True:
        args = {
            "IndexName": "ByGroup",
            "KeyConditionExpression": Key("gsi1pk").eq("ROOMS"),
            "ScanIndexForward": True
        }
        if start:
            args["ExclusiveStartKey"] = start
        result = table.query(**args)
        items.extend(result.get("Items", []))
        start = result.get("LastEvaluatedKey")
        if not start:
            return items


def query_user_memberships(user_id):
    items, start = [], None
    while True:
        args = {
            "IndexName": "ByGroup",
            "KeyConditionExpression": Key("gsi1pk").eq(f"USER#{user_id}")
        }
        if start:
            args["ExclusiveStartKey"] = start
        result = table.query(**args)
        items.extend(result.get("Items", []))
        start = result.get("LastEvaluatedKey")
        if not start:
            return items


def query_user_invites(user_id):
    items, start = [], None
    while True:
        args = {
            "IndexName": "ByGroup",
            "KeyConditionExpression": Key("gsi1pk").eq(f"INVITER#{user_id}")
        }
        if start:
            args["ExclusiveStartKey"] = start
        result = table.query(**args)
        items.extend(result.get("Items", []))
        start = result.get("LastEvaluatedKey")
        if not start:
            return items


def list_rooms(user_id):
    ensure_global_room()
    memberships = query_user_memberships(user_id)
    joined = {item["room_id"] for item in memberships}
    now = int(time.time())
    rooms = [room for room in query_all_rooms() if room_is_active(room, now)]
    for room in rooms:
        if room.get("id") != "global":
            room["expires_at"] = room_expiry_timestamp(room)
        room["isMember"] = room["id"] == "global" or room["id"] in joined
        room["created_by"] = room.get("created_by", "")
        room["online"] = online_count(room["id"])
    return sorted(
        [r for r in rooms if r.get("visibility") == "public" or r["isMember"]],
        key=lambda r: (not r.get("is_main", False), r.get("created_at", ""))
    )


def membership_item(room_id, user_id, role="member"):
    return {
        "pk": f"ROOM#{room_id}", "sk": f"MEMBER#{user_id}",
        "gsi1pk": f"USER#{user_id}", "gsi1sk": f"ROOM#{room_id}",
        "entity": "membership", "room_id": room_id, "user_id": user_id,
        "role": role, "joined_at": datetime.now(timezone.utc).isoformat()
    }


def create_membership(room_id, user_id, role="member"):
    try:
        table.put_item(
            Item=membership_item(room_id, user_id, role),
            ConditionExpression="attribute_not_exists(pk)"
        )
    except ClientError as exc:
        if not is_conditional_failure(exc):
            raise


def room_membership_count(user_id):
    now = int(time.time())
    active_room_ids = {
        room.get("id") for room in query_all_rooms()
        if room.get("id") != "global" and room_is_active(room, now)
    }
    return sum(
        1 for item in query_user_memberships(user_id)
        if item.get("room_id") in active_room_ids
    )


def new_room_id():
    return uuid.uuid4().hex[:12]


def create_room(user_id, data):
    require_profile(user_id)
    name = " ".join(str(data.get("name", "")).strip().split())
    description = " ".join(str(data.get("description", "")).strip().split())
    topic = " ".join(str(data.get("topic", "")).strip().split())
    visibility = data.get("visibility")
    if len(name) < 3 or len(name) > 48 or len(topic) < 2 or len(topic) > 48:
        raise ChatError("Add a group name (3–48 characters) and topic (2–48 characters).")
    if visibility not in ("public", "private"):
        raise ChatError("Choose public or private for this group.")
    if room_membership_count(user_id) >= 5:
        raise ChatError("You have reached the five group limit.", 429)
    room_id = new_room_id()
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:30] or "anime-room"
    now_seconds = int(time.time())
    now = datetime.now(timezone.utc).isoformat()
    expires_at = now_seconds + GROUP_ROOM_TTL
    room = {
        "pk": f"ROOM#{room_id}", "sk": "META", "gsi1pk": "ROOMS",
        "gsi3pk": "EXPIRY", "gsi3sk": f"{expires_at:010d}#ROOM#{room_id}#META",
        "gsi1sk": now, "entity": "room", "id": room_id, "slug": slug,
        "name": name, "description": description[:180], "topic": topic,
        "visibility": visibility, "created_by": user_id, "created_at": now,
        "is_main": False, "room_expires_at": expires_at
    }
    invite_code = None
    transaction = [
        {
            "Put": {
                "TableName": table.name,
                "Item": room,
                "ConditionExpression": "attribute_not_exists(pk)"
            }
        },
        {
            "Put": {
                "TableName": table.name,
                "Item": membership_item(room_id, user_id, "owner"),
                "ConditionExpression": "attribute_not_exists(pk)"
            }
        }
    ]
    if visibility == "private":
        invite_code, invite = new_invite_item(room_id, user_id, expires_at)
        transaction.append({
            "Put": {
                "TableName": table.name,
                "Item": invite,
                "ConditionExpression": "attribute_not_exists(pk)"
            }
        })
    try:
        ddb.meta.client.transact_write_items(TransactItems=transaction)
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "TransactionCanceledException":
            raise ChatError("Could not create that group. Try again.", 409)
        raise
    return {"id": room_id, "slug": slug, "invite_code": invite_code}


def new_invite_item(room_id, user_id, room_expires_at=None):
    code = secrets.token_urlsafe(12).replace("-", "A").replace("_", "B")
    now = int(time.time())
    expires_at = now + 7 * 24 * 3600
    if room_expires_at is not None:
        expires_at = min(expires_at, int(room_expires_at))
    if expires_at <= now:
        raise ChatError("That group no longer exists.", 404)
    return code, {
        "pk": f"INVITE#{code}", "sk": "META", "entity": "invite",
        "gsi1pk": f"INVITER#{user_id}", "gsi1sk": f"{now:010d}#INVITE#{code}",
        "gsi3pk": "EXPIRY", "gsi3sk": f"{expires_at:010d}#INVITE#{code}#META",
        "room_id": room_id, "created_by": user_id, "uses": 0,
        "max_uses": 50, "created_at": now, "expires_at": expires_at
    }


def create_invite(room_id, user_id):
    room = room_item(room_id)
    if not room or not member_item(room_id, user_id):
        raise ChatError("You are not a member of that group.", 403)
    code, invite = new_invite_item(room_id, user_id, room_expiry_timestamp(room))
    table.put_item(Item=invite, ConditionExpression="attribute_not_exists(pk)")
    return code


def preview_private(code):
    code = str(code or "").strip()
    invite = table.get_item(Key={"pk": f"INVITE#{code}", "sk": "META"}).get("Item")
    now = int(time.time())
    if not code or not invite or invite.get("expires_at", 0) <= now or invite.get("uses", 0) >= invite.get("max_uses", 0):
        raise ChatError("That invite is expired or not valid.", 404)
    room = room_item(invite.get("room_id", ""))
    if not room or room.get("visibility") != "private":
        raise ChatError("That group no longer exists.", 404)
    return {
        "id": room["id"],
        "name": room.get("name", "Private group"),
        "description": room.get("description", ""),
        "topic": room.get("topic", "Anime"),
        "visibility": "private", "expires_at": room_expiry_timestamp(room)
    }


def join_private(user_id, code):
    invite = table.get_item(Key={"pk": f"INVITE#{code}", "sk": "META"}).get("Item")
    now = int(time.time())
    if not invite or invite.get("expires_at", 0) <= now or invite.get("uses", 0) >= invite.get("max_uses", 0):
        raise ChatError("That invite is expired or not valid.", 404)
    room_id = invite["room_id"]
    if not room_item(room_id):
        raise ChatError("That group no longer exists.", 404)
    if member_item(room_id, user_id):
        return {"room_id": room_id}
    try:
        ddb.meta.client.transact_write_items(TransactItems=[
            {
                "Update": {
                    "TableName": table.name,
                    "Key": {"pk": f"INVITE#{code}", "sk": "META"},
                    "UpdateExpression": "ADD #uses :one",
                    "ConditionExpression": "#uses < #max AND expires_at > :now",
                    "ExpressionAttributeNames": {"#uses": "uses", "#max": "max_uses"},
                    "ExpressionAttributeValues": {":one": 1, ":now": now}
                }
            },
            {
                "Put": {
                    "TableName": table.name,
                    "Item": membership_item(room_id, user_id),
                    "ConditionExpression": "attribute_not_exists(pk)"
                }
            }
        ])
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "TransactionCanceledException":
            if member_item(room_id, user_id):
                return {"room_id": room_id}
            raise ChatError("That invite is expired or not valid.", 404)
        raise
    return {"room_id": room_id}


def reaction_summary(item):
    if isinstance(item.get("reactions"), dict):
        return {emoji: int(count) for emoji, count in item["reactions"].items() if int(count) > 0}
    reactions = {}
    query_args = {
        "KeyConditionExpression": Key("pk").eq(f"MESSAGE#{item['id']}") & Key("sk").begins_with("REACTION#")
    }
    while True:
        page = table.query(**query_args)
        for reaction in page.get("Items", []):
            emoji = reaction["emoji"]
            reactions[emoji] = reactions.get(emoji, 0) + 1
        start = page.get("LastEvaluatedKey")
        if not start:
            break
        query_args["ExclusiveStartKey"] = start
    try:
        table.update_item(
            Key={"pk": item["pk"], "sk": item["sk"]},
            UpdateExpression="SET reactions = :reactions",
            ConditionExpression="attribute_not_exists(reactions)",
            ExpressionAttributeValues={":reactions": reactions}
        )
    except ClientError as exc:
        if not is_conditional_failure(exc):
            raise
        current = message_item_by_id(item["id"])
        if current and isinstance(current.get("reactions"), dict):
            reactions = current["reactions"]
    item["reactions"] = reactions
    return {emoji: int(count) for emoji, count in reactions.items() if int(count) > 0}


def clean_message(item):
    reactions = reaction_summary(item)
    return {
        "id": item["id"], "room_id": item["room_id"], "user_id": item["user_id"],
        "display_name": item["display_name"], "body": item.get("body", ""),
        "is_spoiler": bool(item.get("is_spoiler")), "media_path": item.get("media_path"),
        "media_kind": item.get("media_kind"), "reactions": reactions,
        "reply_to": item.get("reply_to"), "created_at": item["created_at"]
    }


def message_item_by_id(message_id):
    result = table.query(
        IndexName="ByMessage",
        KeyConditionExpression=Key("gsi2pk").eq(f"MESSAGE#{message_id}")
    )
    item = (result.get("Items") or [None])[0]
    if item and item.get("expires_at", 0) <= int(time.time()):
        return None
    return item


def list_messages(room_id, user_id, before=None, limit=50):
    require_member(room_id, user_id)
    try:
        requested_limit = int(limit)
    except (TypeError, ValueError):
        raise ChatError("Message limit must be a number.", 400)
    page_limit = min(max(requested_limit, 1), 50)
    cutoff = datetime.fromtimestamp(time.time() - message_ttl_for_room(room_id), timezone.utc).isoformat()
    low, high = f"MSG#{cutoff}", "MSG#~"
    if before:
        high = f"MSG#{before}#"
    result = table.query(
        KeyConditionExpression=Key("pk").eq(f"ROOM#{room_id}") & Key("sk").between(low, high),
        ScanIndexForward=False, Limit=page_limit
    )
    rows = [clean_message(item) for item in result.get("Items", []) if item.get("expires_at", 0) > int(time.time())]
    rows.reverse()
    return {"messages": rows, "hasMore": len(rows) == page_limit}


def publish_event(room_id, message):
    endpoint = f"https://{os.environ['EVENTS_API_HTTP_HOST']}/event"
    body = json.dumps({"channel": f"/chat/{room_id}", "events": [json.dumps(message, separators=(",", ":"))]})
    req = AWSRequest(method="POST", url=endpoint, data=body, headers={"content-type": "application/json"})
    credentials = boto3.Session().get_credentials().get_frozen_credentials()
    SigV4Auth(credentials, "appsync", os.environ["AWS_REGION"]).add_auth(req)
    import urllib.request
    request = urllib.request.Request(endpoint, data=body.encode(), headers=dict(req.headers), method="POST")
    with urllib.request.urlopen(request, timeout=5) as result:
        if result.status >= 300:
            raise RuntimeError("AppSync event publish failed")


def send_message(room_id, user_id, data):
    room = require_member(room_id, user_id)
    profile = require_profile(user_id)
    body = str(data.get("body", "")).strip()
    media_path = data.get("media_path")
    media_kind = data.get("media_kind")
    reply_to_id = str(data.get("reply_to_id") or "").strip()
    reply_to = None
    if reply_to_id:
        parent = message_item_by_id(reply_to_id)
        if not parent or parent.get("room_id") != room_id:
            raise ChatError("That message is no longer available in this room.", 404)
        reply_to = {
            "id": parent["id"],
            "display_name": parent.get("display_name", "Anime fan"),
            "body": "Spoiler message" if parent.get("is_spoiler") else str(parent.get("body", ""))[:180],
            "media_kind": parent.get("media_kind"),
            "is_spoiler": bool(parent.get("is_spoiler"))
        }
    if len(body) > 500 or (not body and not media_path):
        raise ChatError("Messages must be 1–500 characters or include an attachment.")
    if media_path and not str(media_path).startswith(f"{room_id}/{user_id}/"):
        raise ChatError("That attachment does not belong to your account.", 403)
    now_seconds = int(time.time())
    message_expires_at = now_seconds + message_ttl_for_room(room_id)
    room_expires_at = room_expiry_timestamp(room)
    if room_expires_at is not None:
        if room_expires_at <= now_seconds:
            raise ChatError("That group no longer exists.", 404)
        message_expires_at = min(message_expires_at, room_expires_at)
    if media_path:
        media = table.get_item(Key={"pk": f"MEDIA#{media_path}", "sk": "META"}).get("Item")
        if (
            not media
            or media.get("user_id") != user_id
            or media.get("room_id") != room_id
            or media_expiry_timestamp(media) <= now_seconds
        ):
            raise ChatError("Upload that attachment again before sending.", 400)
    try:
        table.update_item(
            Key={"pk": f"USER#{user_id}", "sk": "PROFILE"},
            UpdateExpression="SET last_message_at = :now",
            ConditionExpression="attribute_not_exists(last_message_at) OR last_message_at <= :min",
            ExpressionAttributeValues={":now": now_seconds, ":min": now_seconds - 1}
        )
    except ClientError as exc:
        if is_conditional_failure(exc):
            raise ChatError("Slow down a sec — let the room catch up.", 429)
        raise
    moderation_reason = message_moderation_reason(body)
    if moderation_reason:
        raise ChatError(moderation_reason, 422)
    created = datetime.now(timezone.utc).isoformat()
    message_id = uuid.uuid4().hex
    item = {
        "pk": f"ROOM#{room_id}", "sk": f"MSG#{created}#{message_id}",
        "gsi2pk": f"MESSAGE#{message_id}", "gsi2sk": f"ROOM#{room_id}",
        "gsi3pk": "EXPIRY", "gsi3sk": f"{message_expires_at:010d}#ROOM#{room_id}#MSG#{created}#{message_id}",
        "entity": "message", "id": message_id, "room_id": room_id,
        "user_id": user_id, "display_name": profile["display_name"],
        "body": body, "is_spoiler": bool(data.get("is_spoiler")),
        "media_path": media_path, "media_kind": media_kind,
        "reactions": {}, "reply_to": reply_to,
        "created_at": created, "expires_at": message_expires_at
    }
    table.put_item(Item=item)
    if media_path:
        table.update_item(
            Key={"pk": f"MEDIA#{media_path}", "sk": "META"},
            UpdateExpression="SET media_expires_at = :expires, gsi3sk = :expiry_key, message_id = :id, #entity = :entity",
            ExpressionAttributeNames={"#entity": "entity"},
            ExpressionAttributeValues={
                ":expires": message_expires_at,
                ":expiry_key": f"{message_expires_at:010d}#MEDIA#{media_path}#META",
                ":id": message_id,
                ":entity": "media"
            }
        )
    message = clean_message(item)
    try:
        publish_event(room_id, message)
    except Exception:
        log.exception("Saved message, but realtime publication failed")
    return message


def toggle_reaction(message_id, user_id, emoji):
    if not emoji or len(emoji) > 12:
        raise ChatError("That reaction is not supported.")
    message = message_item_by_id(message_id)
    if not message:
        raise ChatError("That message has expired or was removed.", 404)
    require_member(message["room_id"], user_id)
    reaction_summary(message)
    reaction_key = {"pk": f"MESSAGE#{message_id}", "sk": f"REACTION#{user_id}#{emoji}"}
    update_key = {"pk": message["pk"], "sk": message["sk"]}
    reaction_exists = bool(table.get_item(Key=reaction_key).get("Item"))
    for attempt in range(2):
        try:
            if reaction_exists:
                ddb.meta.client.transact_write_items(TransactItems=[
                    {
                        "Delete": {
                            "TableName": table.name,
                            "Key": reaction_key,
                            "ConditionExpression": "attribute_exists(pk)"
                        }
                    },
                    {
                        "Update": {
                            "TableName": table.name,
                            "Key": update_key,
                            "UpdateExpression": "SET reactions.#reaction = if_not_exists(reactions.#reaction, :zero) - :one",
                            "ConditionExpression": "attribute_exists(reactions.#reaction) AND reactions.#reaction >= :one",
                            "ExpressionAttributeNames": {"#reaction": emoji},
                            "ExpressionAttributeValues": {":zero": 0, ":one": 1}
                        }
                    }
                ])
            else:
                ddb.meta.client.transact_write_items(TransactItems=[
                    {
                        "Put": {
                            "TableName": table.name,
                            "Item": {
                                **reaction_key, "entity": "reaction", "emoji": emoji,
                                "user_id": user_id, "room_id": message["room_id"],
                                "gsi2pk": f"ROOMREACTIONS#{message['room_id']}",
                                "gsi2sk": f"REACTION#{message_id}#{user_id}#{emoji}"
                            },
                            "ConditionExpression": "attribute_not_exists(pk)"
                        }
                    },
                    {
                        "Update": {
                            "TableName": table.name,
                            "Key": update_key,
                            "UpdateExpression": "SET reactions.#reaction = if_not_exists(reactions.#reaction, :zero) + :one",
                            "ConditionExpression": "attribute_exists(pk)",
                            "ExpressionAttributeNames": {"#reaction": emoji},
                            "ExpressionAttributeValues": {":zero": 0, ":one": 1}
                        }
                    }
                ])
            break
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") != "TransactionCanceledException":
                raise
            if attempt == 1:
                raise ChatError("That reaction changed. Try again.", 409)
            message = message_item_by_id(message_id)
            if not message:
                raise ChatError("That message has expired or was removed.", 404)
            reaction_summary(message)
            reaction_exists = bool(table.get_item(Key=reaction_key).get("Item"))
            update_key = {"pk": message["pk"], "sk": message["sk"]}
    updated = message_item_by_id(message_id)
    if not updated:
        raise ChatError("That message has expired or was removed.", 404)
    message = clean_message(updated)
    try:
        publish_event(message["room_id"], {
            "type": "reaction", "id": message_id, "reactions": message["reactions"]
        })
    except Exception:
        log.exception("Saved reaction, but realtime publication failed")
    return message["reactions"]


def online_count(room_id):
    now = int(time.time())
    count = 0
    query_args = {
        "KeyConditionExpression": Key("pk").eq(f"PRESENCE#{room_id}")
    }
    while True:
        page = table.query(**query_args)
        count += sum(1 for row in page.get("Items", []) if row.get("expires_at", 0) > now)
        start = page.get("LastEvaluatedKey")
        if not start:
            return count
        query_args["ExclusiveStartKey"] = start


def reports_for_user(user_id=None, pending_only=False):
    query_args = {
        "IndexName": "ByGroup",
        "KeyConditionExpression": Key("gsi1pk").eq("REPORTS"),
        "ScanIndexForward": False
    }
    filters = []
    if user_id:
        filters.append(Attr("user_id").eq(user_id))
    if pending_only:
        filters.append(Attr("status").eq("pending"))
    if filters:
        query_args["FilterExpression"] = filters[0]
        for expression in filters[1:]:
            query_args["FilterExpression"] = query_args["FilterExpression"] & expression
    rows, start = [], None
    while True:
        if start:
            query_args["ExclusiveStartKey"] = start
        page = table.query(**query_args)
        rows.extend(page.get("Items", []))
        start = page.get("LastEvaluatedKey")
        if not start:
            return rows


def query_room_messages(room_id):
    rows, start = [], None
    query_args = {
        "KeyConditionExpression": Key("pk").eq(f"ROOM#{room_id}") & Key("sk").begins_with("MSG#"),
        "ScanIndexForward": True
    }
    while True:
        if start:
            query_args["ExclusiveStartKey"] = start
        page = table.query(**query_args)
        rows.extend(page.get("Items", []))
        start = page.get("LastEvaluatedKey")
        if not start:
            return rows


def remove_message(message):
    media_path = message.get("media_path")
    if media_path:
        s3.delete_object(Bucket=os.environ["MEDIA_BUCKET"], Key=media_path)
        table.delete_item(Key={"pk": f"MEDIA#{media_path}", "sk": "META"})
    query_args = {
        "KeyConditionExpression": Key("pk").eq(f"MESSAGE#{message['id']}") & Key("sk").begins_with("REACTION#")
    }
    while True:
        page = table.query(**query_args)
        for reaction in page.get("Items", []):
            table.delete_item(Key={"pk": reaction["pk"], "sk": reaction["sk"]})
        start = page.get("LastEvaluatedKey")
        if not start:
            break
        query_args["ExclusiveStartKey"] = start
    table.delete_item(Key={"pk": message["pk"], "sk": message["sk"]})


def delete_guest_data(user_id):
    profile = profile_item(user_id)
    memberships = query_user_memberships(user_id)
    room_ids = {item["room_id"] for item in memberships}
    room_ids.add("global")
    deleted_messages = 0
    removed_reactions = 0
    for room_id in sorted(room_ids):
        for message in query_room_messages(room_id):
            reaction_args = {
                "KeyConditionExpression": Key("pk").eq(f"MESSAGE#{message['id']}") & Key("sk").begins_with("REACTION#")
            }
            reactions, start = [], None
            while True:
                if start:
                    reaction_args["ExclusiveStartKey"] = start
                page = table.query(**reaction_args)
                reactions.extend(page.get("Items", []))
                start = page.get("LastEvaluatedKey")
                if not start:
                    break
            if message.get("user_id") == user_id:
                remove_message(message)
                deleted_messages += 1
                continue
            own_reactions = [reaction for reaction in reactions if reaction.get("user_id") == user_id]
            if not own_reactions:
                continue
            for reaction in own_reactions:
                table.delete_item(Key={"pk": reaction["pk"], "sk": reaction["sk"]})
            counts = dict(message.get("reactions") or {})
            for reaction in own_reactions:
                emoji = reaction["emoji"]
                counts[emoji] = max(0, int(counts.get(emoji, 0)) - 1)
                if counts[emoji] == 0:
                    counts.pop(emoji)
            table.update_item(
                Key={"pk": message["pk"], "sk": message["sk"]},
                UpdateExpression="SET reactions = :reactions",
                ExpressionAttributeValues={":reactions": counts}
            )
            removed_reactions += len(own_reactions)
    for report in reports_for_user(user_id=user_id):
        table.delete_item(Key={"pk": report["pk"], "sk": report["sk"]})
    for invite in query_user_invites(user_id):
        table.delete_item(Key={"pk": invite["pk"], "sk": invite["sk"]})
    media_args = {
        "IndexName": "ByExpiry",
        "KeyConditionExpression": Key("gsi3pk").eq("EXPIRY"),
        "FilterExpression": Attr("entity").eq("media") & Attr("user_id").eq(user_id)
    }
    start = None
    while True:
        if start:
            media_args["ExclusiveStartKey"] = start
        page = table.query(**media_args)
        for media in page.get("Items", []):
            s3.delete_object(Bucket=os.environ["MEDIA_BUCKET"], Key=media["path"])
            table.delete_item(Key={"pk": media["pk"], "sk": media["sk"]})
        start = page.get("LastEvaluatedKey")
        if not start:
            break
    for membership in memberships:
        table.delete_item(Key={"pk": membership["pk"], "sk": membership["sk"]})
    for room_id in room_ids:
        table.delete_item(Key={"pk": f"PRESENCE#{room_id}", "sk": f"USER#{user_id}"})
    if profile:
        table.delete_item(
            Key={"pk": f"NAME#{profile['display_name'].casefold()}", "sk": "CLAIM"},
            ConditionExpression="user_id = :user",
            ExpressionAttributeValues={":user": user_id}
        )
        table.delete_item(Key={"pk": f"USER#{user_id}", "sk": "PROFILE"})
    anonymized_rooms = 0
    for room in query_all_rooms():
        if room.get("created_by") == user_id and room.get("id") != "global":
            table.update_item(
                Key={"pk": room["pk"], "sk": room["sk"]},
                UpdateExpression="SET created_by = :deleted",
                ExpressionAttributeValues={":deleted": "deleted guest"}
            )
            anonymized_rooms += 1
    return {
        "deleted_messages": deleted_messages,
        "removed_reactions": removed_reactions,
        "anonymized_rooms": anonymized_rooms
    }


def moderation_response(event, method, path, body):
    headers = event.get("headers") or {}
    supplied = headers.get("x-moderator-key") or headers.get("X-Moderator-Key") or ""
    if not supplied or not hmac.compare_digest(supplied.encode("utf-8"), get_moderator_secret()):
        raise ChatError("Moderator sign-in is required.", 401)
    if path == "/api/moderation/reports" and method == "GET":
        reports = reports_for_user(pending_only=True)[:100]
        rows = []
        for report in reports:
            message = message_item_by_id(report.get("message_id", ""))
            rows.append({
                "id": report["pk"].removeprefix("REPORT#"),
                "reason": report.get("reason", "Community report"),
                "created_at": report.get("created_at"),
                "reporter_name": report.get("reporter_name", "Guest"),
                "message": clean_message(message) if message else None
            })
        return response(200, {"reports": rows})
    match = re.fullmatch(r"/api/moderation/reports/([a-f0-9]+)/review", path)
    if match and method == "POST":
        report_id = match.group(1)
        report = table.get_item(Key={"pk": f"REPORT#{report_id}", "sk": "META"}).get("Item")
        if not report or report.get("expires_at", 0) <= int(time.time()):
            raise ChatError("That report has expired or was removed.", 404)
        action = str(body.get("action", ""))
        if action not in ("dismiss", "remove"):
            raise ChatError("Choose dismiss or remove.")
        if action == "remove":
            message = message_item_by_id(report.get("message_id", ""))
            if message:
                remove_message(message)
            related = reports_for_user()
            for item in related:
                if item.get("message_id") == report.get("message_id") and item.get("status", "pending") == "pending":
                    table.update_item(
                        Key={"pk": item["pk"], "sk": item["sk"]},
                        UpdateExpression="SET #status = :status, reviewed_at = :reviewed",
                        ExpressionAttributeNames={"#status": "status"},
                        ExpressionAttributeValues={":status": "removed", ":reviewed": datetime.now(timezone.utc).isoformat()}
                    )
            return response(200, {"ok": True, "action": "remove"})
        table.update_item(
            Key={"pk": report["pk"], "sk": report["sk"]},
            UpdateExpression="SET #status = :status, reviewed_at = :reviewed",
            ExpressionAttributeNames={"#status": "status"},
            ExpressionAttributeValues={":status": "dismissed", ":reviewed": datetime.now(timezone.utc).isoformat()}
        )
        return response(200, {"ok": True, "action": "dismiss"})
    raise ChatError("Route not found.", 404)


def event_query_string(event):
    raw = event.get("rawQueryString")
    if isinstance(raw, str) and raw:
        return raw
    values = event.get("queryStringParameters") or {}
    return urlencode(values, doseq=True)


def handle_api(event):
    request_context = event.get("requestContext", {})
    method = (request_context.get("http", {}).get("method") or event.get("httpMethod") or "GET").upper()
    path = unquote(event.get("rawPath") or event.get("path") or "/")
    stage = request_context.get("stage")
    if stage and stage != "$default" and path.startswith(f"/{stage}/"):
        path = path[len(stage) + 1:]
    elif stage and stage != "$default" and path == f"/{stage}":
        path = "/"
    if method == "OPTIONS":
        return response(204)
    body = {}
    if event.get("body"):
        try:
            body = json.loads(event["body"])
        except Exception:
            raise ChatError("That request could not be read.")
        if not isinstance(body, dict):
            raise ChatError("That request should be a JSON object.")
    if path == "/api/session" and method in ("GET", "POST"):
        user_id = str(uuid.uuid4())
        ensure_global_room()
        create_membership("global", user_id)
        return response(200, {"user_id": user_id, "token": issue_token(user_id)})
    if path.startswith("/api/moderation/"):
        return moderation_response(event, method, path, body)
    user_id = app_user(event)
    if path == "/api/data/export" and method == "GET":
        profile = profile_item(user_id)
        memberships = query_user_memberships(user_id)
        rooms = {room["id"]: room for room in query_all_rooms()}
        return response(200, {
            "guest": {"id": user_id, "display_name": profile.get("display_name") if profile else None},
            "memberships": [
                {"room_id": item["room_id"], "room_name": rooms.get(item["room_id"], {}).get("name", "Unknown room")}
                for item in memberships
            ],
            "invites": [
                {"invite_code": item["pk"].removeprefix("INVITE#"), "room_id": item.get("room_id"), "created_at": item.get("created_at"), "expires_at": item.get("expires_at"), "uses": item.get("uses")}
                for item in query_user_invites(user_id)
            ],
            "reports": [
                {"id": item["pk"].removeprefix("REPORT#"), "reason": item.get("reason"), "created_at": item.get("created_at"), "status": item.get("status", "pending")}
                for item in reports_for_user(user_id=user_id)
            ]
        })
    if path == "/api/data" and method == "DELETE":
        return response(200, {"ok": True, **delete_guest_data(user_id)})
    if path == "/api/profile/suggestions" and method == "GET":
        suggestions = []
        while len(suggestions) < 3:
            name = f"{secrets.choice(NAME_PARTS)}-{secrets.randbelow(9000) + 1000}"
            try:
                table.put_item(
                    Item={"pk": f"NAME#{name.lower()}", "sk": "CLAIM", "user_id": "suggestion"},
                    ConditionExpression="attribute_not_exists(pk)"
                )
                table.delete_item(Key={"pk": f"NAME#{name.lower()}", "sk": "CLAIM"})
                suggestions.append(name)
            except ClientError as exc:
                if is_conditional_failure(exc):
                    continue
                raise
        return response(200, {"suggestions": suggestions})
    if path == "/api/profile" and method == "GET":
        profile = profile_item(user_id)
        return response(200, {"profile": profile and {"id": user_id, "display_name": profile["display_name"]}})
    if path == "/api/profile" and method == "PUT":
        name = " ".join(str(body.get("display_name", "")).strip().split())
        if not re.fullmatch(r"[\w \-]{3,24}", name, flags=re.UNICODE):
            raise ChatError("Use 3–24 letters, numbers, spaces, _ or -.")
        normalized = name.casefold()
        old = profile_item(user_id)
        transaction = [
            {
                "Put": {
                    "TableName": table.name,
                    "Item": {"pk": f"NAME#{normalized}", "sk": "CLAIM", "user_id": user_id},
                    "ConditionExpression": "attribute_not_exists(pk) OR user_id = :user",
                    "ExpressionAttributeValues": {":user": user_id}
                }
            },
            {
                "Put": {
                    "TableName": table.name,
                    "Item": {
                        "pk": f"USER#{user_id}", "sk": "PROFILE", "entity": "profile",
                        "user_id": user_id, "display_name": name
                    }
                }
            }
        ]
        if old and old.get("display_name", "").casefold() != normalized:
            old_claim = table.get_item(
                Key={"pk": f"NAME#{old['display_name'].casefold()}", "sk": "CLAIM"},
                ConsistentRead=True
            ).get("Item")
            if old_claim and old_claim.get("user_id") == user_id:
                transaction.append({
                    "Delete": {
                        "TableName": table.name,
                        "Key": {"pk": f"NAME#{old['display_name'].casefold()}", "sk": "CLAIM"},
                        "ConditionExpression": "user_id = :user",
                        "ExpressionAttributeValues": {":user": user_id}
                    }
                })
        try:
            ddb.meta.client.transact_write_items(TransactItems=transaction)
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code")
            if code == "TransactionCanceledException":
                claim = table.get_item(Key={"pk": f"NAME#{normalized}", "sk": "CLAIM"}).get("Item")
                if claim and claim.get("user_id") != user_id:
                    raise ChatError("That username is already in use. Please choose another.", 409)
                raise ChatError("That name could not be saved. Try again.", 409)
            raise
        return response(200, {"profile": {"id": user_id, "display_name": name}})
    if path == "/api/rooms" and method == "GET":
        return response(200, {"rooms": list_rooms(user_id)})
    if path == "/api/rooms" and method == "POST":
        return response(201, create_room(user_id, body))
    if path == "/api/rooms/members" and method == "GET":
        ensure_global_room()
        memberships = query_user_memberships(user_id)
        return response(200, {"memberships": [
            {"room_id": item["room_id"]} for item in memberships
            if room_item(item.get("room_id"))
        ]})
    match = re.fullmatch(r"/api/rooms/([^/]+)/join", path)
    if match and method == "POST":
        room_id = match.group(1)
        room = room_item(room_id)
        if not room or room.get("visibility") != "public":
            raise ChatError("That public group could not be found.", 404)
        create_membership(room_id, user_id)
        return response(200, {"room_id": room_id})
    match = re.fullmatch(r"/api/rooms/([^/]+)/invites", path)
    if match and method == "POST":
        code = create_invite(match.group(1), user_id)
        return response(200, {"invite_code": code})
    if path == "/api/invites/preview" and method == "POST":
        room = preview_private(str(body.get("invite_code", "")).strip())
        return response(200, {"room": room})
    if path == "/api/invites/join" and method == "POST":
        return response(200, join_private(user_id, str(body.get("invite_code", "")).strip()))
    match = re.fullmatch(r"/api/rooms/([^/]+)/messages", path)
    if match and method == "GET":
        from urllib.parse import parse_qs
        query = parse_qs(event_query_string(event))
        before = (query.get("before") or [None])[0]
        limit = (query.get("limit") or ["50"])[0]
        return response(200, list_messages(match.group(1), user_id, before, limit))
    if match and method == "POST":
        return response(201, {"message": send_message(match.group(1), user_id, body)})
    match = re.fullmatch(r"/api/messages/([^/]+)/reactions", path)
    if match and method == "POST":
        reactions = toggle_reaction(match.group(1), user_id, str(body.get("emoji", "")))
        return response(200, {"reactions": reactions})
    match = re.fullmatch(r"/api/messages/([^/]+)/report", path)
    if match and method == "POST":
        message = message_item_by_id(match.group(1))
        if not message:
            raise ChatError("That message has expired or was removed.", 404)
        require_member(message["room_id"], user_id)
        report_id = uuid.uuid4().hex
        profile = profile_item(user_id)
        created_at = datetime.now(timezone.utc).isoformat()
        expires_at = int(time.time()) + REPORT_TTL
        table.put_item(Item={
            "pk": f"REPORT#{report_id}", "sk": "META", "entity": "report",
            "gsi1pk": "REPORTS", "gsi1sk": f"{created_at}#{report_id}",
            "gsi3pk": "EXPIRY", "gsi3sk": f"{expires_at:010d}#REPORT#{report_id}#META",
            "message_id": match.group(1), "user_id": user_id,
            "reporter_name": profile.get("display_name", "Guest") if profile else "Guest",
            "reason": str(body.get("reason", "Community report"))[:120],
            "created_at": created_at, "status": "pending", "expires_at": expires_at
        })
        return response(201, {"ok": True})
    match = re.fullmatch(r"/api/rooms/([^/]+)/online", path)
    if match and method == "GET":
        require_member(match.group(1), user_id)
        return response(200, {"online": online_count(match.group(1))})
    match = re.fullmatch(r"/api/rooms/([^/]+)/presence", path)
    if match and method == "PUT":
        room_id = match.group(1)
        require_member(room_id, user_id)
        profile = require_profile(user_id)
        now = int(time.time())
        table.put_item(Item={
            "pk": f"PRESENCE#{room_id}", "sk": f"USER#{user_id}",
            "entity": "presence", "user_id": user_id,
            "display_name": profile["display_name"], "expires_at": now + PRESENCE_TTL
        })
        return response(200, {"online": online_count(room_id)})
    if path == "/api/media/upload" and method == "POST":
        path_key = str(body.get("path", ""))
        content_type = str(body.get("content_type", ""))
        if content_type not in ALLOWED_MEDIA or not path_key.startswith(f"{body.get('room_id')}/{user_id}/"):
            raise ChatError("That attachment is not allowed.", 400)
        try:
            size = int(body.get("size", 0))
        except (TypeError, ValueError):
            raise ChatError("That attachment size is invalid.", 400)
        if size < 1:
            raise ChatError("That attachment size is invalid.", 400)
        if size > 6 * 1024 * 1024:
            raise ChatError("Images and GIFs must be 6 MB or smaller.", 413)
        room_id = str(body["room_id"])
        room = require_member(room_id, user_id)
        now = int(time.time())
        room_expires_at = room_expiry_timestamp(room)
        if room_expires_at is not None and room_expires_at <= now:
            raise ChatError("That group no longer exists.", 404)
        expires_at = now + message_ttl_for_room(room_id)
        upload_expires_in = 120
        if room_expires_at is not None:
            expires_at = min(expires_at, room_expires_at)
            upload_expires_in = min(upload_expires_in, room_expires_at - now)
        upload = s3.generate_presigned_post(
            Bucket=os.environ["MEDIA_BUCKET"],
            Key=path_key,
            Fields={"Content-Type": content_type},
            Conditions=[
                {"Content-Type": content_type},
                ["content-length-range", 1, 6 * 1024 * 1024]
            ],
            ExpiresIn=upload_expires_in
        )
        table.put_item(Item={
            "pk": f"MEDIA#{path_key}", "sk": "META", "entity": "media",
            "path": path_key, "user_id": user_id, "room_id": room_id,
            "gsi2pk": f"ROOMMEDIA#{room_id}", "gsi2sk": f"MEDIA#{path_key}",
            "gsi3pk": "EXPIRY", "gsi3sk": f"{expires_at:010d}#MEDIA#{path_key}#META",
            "media_expires_at": expires_at
        })
        return response(200, {"upload_url": upload["url"], "fields": upload["fields"]})
    if path == "/api/media/download" and method == "GET":
        from urllib.parse import parse_qs
        key = (parse_qs(event_query_string(event)).get("path") or [""])[0]
        room_id = key.split("/", 1)[0]
        room = require_member(room_id, user_id)
        media = table.get_item(Key={"pk": f"MEDIA#{key}", "sk": "META"}).get("Item")
        now = int(time.time())
        if not media or media_expiry_timestamp(media) <= now:
            raise ChatError("That attachment has expired or was removed.", 404)
        room_expires_at = room_expiry_timestamp(room)
        expires_in = min(120, room_expires_at - now) if room_expires_at is not None else 120
        url = s3.generate_presigned_url(
            "get_object", Params={"Bucket": os.environ["MEDIA_BUCKET"], "Key": key},
            ExpiresIn=expires_in
        )
        return response(200, {"download_url": url})
    if path == "/api/media/remove" and method == "POST":
        key = str(body.get("path", ""))
        room_id = key.split("/", 1)[0]
        require_member(room_id, user_id)
        if not key.startswith(f"{room_id}/{user_id}/"):
            raise ChatError("That attachment does not belong to your account.", 403)
        s3.delete_object(Bucket=os.environ["MEDIA_BUCKET"], Key=key)
        table.delete_item(Key={"pk": f"MEDIA#{key}", "sk": "META"})
        return response(200, {"ok": True})
    raise ChatError("Route not found.", 404)


def lambda_authorizer(event):
    context = event.get("requestContext", {})
    user_id = token_user(event.get("authorizationToken", ""))
    if not user_id:
        return {"isAuthorized": False}
    operation = context.get("operation", "")
    channel = context.get("channel", "")
    if operation == "EVENT_SUBSCRIBE":
        parts = str(channel).strip("/").split("/")
        if len(parts) < 2 or parts[0] != "chat":
            return {"isAuthorized": False}
        room_id = parts[1]
        if not room_item(room_id) or not member_item(room_id, user_id):
            return {"isAuthorized": False}
    return {"isAuthorized": True, "resolverContext": {"userId": user_id}}


def query_room_items(room_id):
    items, start = [], None
    while True:
        args = {
            "KeyConditionExpression": Key("pk").eq(f"ROOM#{room_id}"),
            "ConsistentRead": True
        }
        if start:
            args["ExclusiveStartKey"] = start
        page = table.query(**args)
        items.extend(page.get("Items", []))
        start = page.get("LastEvaluatedKey")
        if not start:
            return items


def query_room_media(room_id):
    items, start = [], None
    while True:
        args = {
            "IndexName": "ByMessage",
            "KeyConditionExpression": Key("gsi2pk").eq(f"ROOMMEDIA#{room_id}")
        }
        if start:
            args["ExclusiveStartKey"] = start
        page = table.query(**args)
        items.extend(page.get("Items", []))
        start = page.get("LastEvaluatedKey")
        if not start:
            return items


def query_room_reactions(room_id):
    items, start = [], None
    while True:
        args = {
            "IndexName": "ByMessage",
            "KeyConditionExpression": Key("gsi2pk").eq(f"ROOMREACTIONS#{room_id}")
        }
        if start:
            args["ExclusiveStartKey"] = start
        page = table.query(**args)
        items.extend(page.get("Items", []))
        start = page.get("LastEvaluatedKey")
        if not start:
            return items


def backfill_room_reactions(room_id):
    for message in query_room_items(room_id):
        if message.get("entity") != "message":
            continue
        reactions = table.query(
            KeyConditionExpression=Key("pk").eq(f"MESSAGE#{message['id']}") & Key("sk").begins_with("REACTION#")
        ).get("Items", [])
        for reaction in reactions:
            try:
                table.update_item(
                    Key={"pk": reaction["pk"], "sk": reaction["sk"]},
                    UpdateExpression="SET gsi2pk = :room_reactions, gsi2sk = :reaction_key, room_id = :room_id",
                    ConditionExpression="attribute_not_exists(gsi2pk)",
                    ExpressionAttributeValues={
                        ":room_reactions": f"ROOMREACTIONS#{room_id}",
                        ":reaction_key": f"REACTION#{message['id']}#{reaction.get('user_id', '')}#{reaction.get('emoji', '')}",
                        ":room_id": room_id
                    }
                )
            except ClientError as exc:
                if not is_conditional_failure(exc):
                    raise


def backfill_room_media(room_id, room_expires_at):
    for message in query_room_items(room_id):
        media_path = message.get("media_path")
        if message.get("entity") != "message" or not media_path:
            continue
        media = table.get_item(Key={"pk": f"MEDIA#{media_path}", "sk": "META"}).get("Item")
        if not media:
            continue
        expires_at = min(media_expiry_timestamp(media), int(room_expires_at))
        try:
            table.update_item(
                Key={"pk": media["pk"], "sk": media["sk"]},
                UpdateExpression="SET gsi2pk = :room_media, gsi2sk = :media_key, room_id = :room_id, media_expires_at = :expires, gsi3pk = :expiry_pk, gsi3sk = :expiry_key REMOVE expires_at",
                ConditionExpression="attribute_not_exists(gsi2pk)",
                ExpressionAttributeValues={
                    ":room_media": f"ROOMMEDIA#{room_id}",
                    ":media_key": f"MEDIA#{media_path}",
                    ":room_id": room_id,
                    ":expires": expires_at,
                    ":expiry_pk": "EXPIRY",
                    ":expiry_key": f"{expires_at:010d}#MEDIA#{media_path}#META"
                }
            )
        except ClientError as exc:
            if not is_conditional_failure(exc):
                raise


def purge_room(room):
    room_id = room["id"]
    items = query_room_items(room_id)
    members = [item for item in items if item.get("entity") == "membership"]
    messages = [item for item in items if item.get("entity") == "message"]
    media_paths = {
        item.get("media_path") for item in messages if item.get("media_path")
    }
    for media in query_room_media(room_id):
        if media.get("path"):
            media_paths.add(media["path"])
    for path in media_paths:
        s3.delete_object(Bucket=os.environ["MEDIA_BUCKET"], Key=path)
        table.delete_item(Key={"pk": f"MEDIA#{path}", "sk": "META"})
    reaction_keys = {(item["pk"], item["sk"]) for item in query_room_reactions(room_id)}
    for message in messages:
        for reaction in table.query(
            KeyConditionExpression=Key("pk").eq(f"MESSAGE#{message['id']}") & Key("sk").begins_with("REACTION#")
        ).get("Items", []):
            reaction_keys.add((reaction["pk"], reaction["sk"]))
    for pk, sk in reaction_keys:
        table.delete_item(Key={"pk": pk, "sk": sk})
    for member in members:
        for invite in query_user_invites(member["user_id"]):
            if invite.get("room_id") == room_id:
                table.delete_item(Key={"pk": invite["pk"], "sk": invite["sk"]})
    for item in items:
        if item.get("entity") != "room":
            table.delete_item(Key={"pk": item["pk"], "sk": item["sk"]})
    for item in items:
        if item.get("entity") == "room":
            table.delete_item(Key={"pk": item["pk"], "sk": item["sk"]})
    return len(messages)


def backfill_group_expirations(now):
    deleted_rooms = deleted_messages = 0
    for room in query_all_rooms():
        if room.get("id") == "global" or room.get("gsi3pk") == "EXPIRY":
            continue
        expires_at = room_expiry_timestamp(room)
        backfill_room_reactions(room["id"])
        backfill_room_media(room["id"], expires_at)
        if expires_at <= now:
            deleted_messages += purge_room(room)
            deleted_rooms += 1
            continue
        try:
            table.update_item(
                Key={"pk": room["pk"], "sk": "META"},
                UpdateExpression="SET room_expires_at = :expires, gsi3pk = :expiry_pk, gsi3sk = :expiry_sk",
                ConditionExpression="attribute_not_exists(gsi3pk)",
                ExpressionAttributeValues={
                    ":expires": expires_at, ":expiry_pk": "EXPIRY",
                    ":expiry_sk": f"{expires_at:010d}#ROOM#{room['id']}#META"
                }
            )
        except ClientError as exc:
            if not is_conditional_failure(exc):
                raise
    return deleted_rooms, deleted_messages


def purge_expired():
    now = int(time.time())
    deleted_rooms, deleted_messages = backfill_group_expirations(now)
    query_args = {
        "IndexName": "ByExpiry",
        "KeyConditionExpression": Key("gsi3pk").eq("EXPIRY") & Key("gsi3sk").lte(f"{now:010d}#\uffff")
    }
    expired_items = []
    while True:
        page = table.query(**query_args)
        expired_items.extend(page.get("Items", []))
        start = page.get("LastEvaluatedKey")
        if not start:
            break
        query_args["ExclusiveStartKey"] = start
    expired_room_ids = set()
    for item in expired_items:
        if item.get("entity") != "room" or item.get("id") == "global":
            continue
        expired_room_ids.add(item["id"])
        deleted_messages += purge_room(item)
        deleted_rooms += 1
    for item in expired_items:
        room_id = item.get("room_id")
        if room_id in expired_room_ids and item.get("entity") in ("message", "media"):
            continue
        if item.get("entity") == "message":
            media_path = item.get("media_path")
            if media_path:
                s3.delete_object(Bucket=os.environ["MEDIA_BUCKET"], Key=media_path)
                table.delete_item(Key={"pk": f"MEDIA#{media_path}", "sk": "META"})
            for reaction in table.query(
                KeyConditionExpression=Key("pk").eq(f"MESSAGE#{item['id']}") & Key("sk").begins_with("REACTION#")
            ).get("Items", []):
                table.delete_item(Key={"pk": reaction["pk"], "sk": reaction["sk"]})
            deleted_messages += 1
        elif item.get("entity") == "media":
            s3.delete_object(Bucket=os.environ["MEDIA_BUCKET"], Key=item["path"])
        table.delete_item(Key={"pk": item["pk"], "sk": item["sk"]})
    return {"deletedMessages": deleted_messages, "deletedRooms": deleted_rooms}


def lambda_handler(event, context):
    if event.get("source") == "aws.events":
        return purge_expired()
    if "authorizationToken" in event and "requestContext" in event:
        return lambda_authorizer(event)
    try:
        return handle_api(event)
    except ChatError as exc:
        return response(exc.status, {"error": exc.message})
    except Exception:
        log.exception("Chat API request failed")
        return response(500, {"error": "The chat service had a problem. Try again."})



