import hashlib
import hmac
import os
import time
import uuid

import boto3

table = boto3.resource("dynamodb").Table(os.environ["CHAT_TABLE"])
secret = boto3.client("secretsmanager").get_secret_value(
    SecretId=os.environ["SESSION_SECRET_ARN"]
)["SecretString"].encode()


def lambda_handler(event, context):
    try:
        user_id, stamp, signature = event["authorizationToken"].split(".", 2)
        raw = f"{user_id}.{stamp}"
        expected = hmac.new(secret, raw.encode(), hashlib.sha256).hexdigest()
        age = int(time.time()) - int(stamp)
        uuid.UUID(user_id)
        if not hmac.compare_digest(signature, expected) or age < 0 or age > 365 * 86400:
            return {"isAuthorized": False}
        request = event.get("requestContext", {})
        if request.get("operation") == "EVENT_SUBSCRIBE":
            parts = str(request.get("channel", "")).strip("/").split("/")
            if len(parts) != 2 or parts[0] != "chat":
                return {"isAuthorized": False}
            room_id = parts[1]
            room = table.get_item(Key={"pk": f"ROOM#{room_id}", "sk": "META"}).get("Item")
            member = table.get_item(Key={"pk": f"ROOM#{room_id}", "sk": f"MEMBER#{user_id}"}).get("Item")
            if not room or not member:
                return {"isAuthorized": False}
        return {"isAuthorized": True, "resolverContext": {"userId": user_id}}
    except Exception:
        return {"isAuthorized": False}

