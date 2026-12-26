import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, Mock, patch

os.environ.setdefault("CHAT_TABLE", "usaanimeclub-test-chat")
os.environ.setdefault("MEDIA_BUCKET", "usaanimeclub-test-media")
os.environ.setdefault("SESSION_SECRET_ARN", "test-session-secret")
os.environ.setdefault("MODERATOR_SECRET_ARN", "test-moderator-secret")
os.environ.setdefault("EVENTS_API_HTTP_HOST", "test-events-api.appsync-api.ap-south-1.amazonaws.com")
os.environ.setdefault("AWS_EC2_METADATA_DISABLED", "true")
os.environ.setdefault("AWS_ACCESS_KEY_ID", "local-test-key")
os.environ.setdefault("AWS_SECRET_ACCESS_KEY", "local-test-secret")
os.environ.setdefault("AWS_DEFAULT_REGION", "ap-south-1")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "aws-backend"))

import handler


class ChatHandlerTests(unittest.TestCase):
    @patch.object(handler, "require_profile", return_value={"display_name": "Mochi"})
    @patch.object(handler, "room_membership_count", return_value=0)
    @patch.object(handler, "new_room_id", return_value="room-1")
    def test_created_group_has_24_hour_expiry_index(self, _room_id, _count, _profile):
        table = Mock(name="chat-table")
        table.name = "test-chat-table"
        ddb = Mock()
        now = 1_800_000_000
        with patch.object(handler, "table", table), patch.object(handler, "ddb", ddb), \
             patch.object(handler.time, "time", return_value=now):
            result = handler.create_room("guest-1", {
                "name": "Anime club", "topic": "Anime", "visibility": "public"
            })

        self.assertEqual(result["id"], "room-1")
        room = ddb.meta.client.transact_write_items.call_args.kwargs["TransactItems"][0]["Put"]["Item"]
        self.assertEqual(room["room_expires_at"], now + handler.GROUP_ROOM_TTL)
        self.assertEqual(room["gsi3pk"], "EXPIRY")
        self.assertEqual(room["gsi3sk"], f"{now + handler.GROUP_ROOM_TTL:010d}#ROOM#room-1#META")

    def test_legacy_room_expiry_is_derived_from_creation_time(self):
        created_at = "2026-01-01T00:00:00+00:00"
        room = {"id": "room-1", "created_at": created_at}
        expected = int(handler.datetime.fromisoformat(created_at).timestamp()) + handler.GROUP_ROOM_TTL

        self.assertEqual(handler.room_expiry_timestamp(room), expected)
        self.assertTrue(handler.room_is_active(room, expected - 1))
        self.assertFalse(handler.room_is_active(room, expected))

    def test_room_item_hides_expired_group_before_scheduled_cleanup(self):
        table = Mock()
        table.get_item.return_value = {"Item": {"id": "room-1", "expires_at": 1_800_000_000}}
        with patch.object(handler, "table", table), patch.object(handler.time, "time", return_value=1_800_000_000):
            room = handler.room_item("room-1")

        self.assertIsNone(room)

    def test_private_invite_never_outlives_its_group(self):
        now = 1_800_000_000
        with patch.object(handler.time, "time", return_value=now):
            _code, invite = handler.new_invite_item("room-1", "guest-1", now + 900)

        self.assertEqual(invite["expires_at"], now + 900)
        self.assertEqual(invite["gsi3pk"], "EXPIRY")

    def test_media_expiry_supports_non_ttl_media_metadata(self):
        self.assertEqual(handler.media_expiry_timestamp({"media_expires_at": 1_800_000_000}), 1_800_000_000)

    def test_group_message_cannot_outlive_its_room(self):
        now = 1_800_000_000
        room = {"id": "room-1", "room_expires_at": now + 300}
        table = Mock()
        with patch.object(handler, "require_member", return_value=room), \
             patch.object(handler, "require_profile", return_value={"display_name": "Mochi"}), \
             patch.object(handler, "publish_event"), patch.object(handler, "table", table), \
             patch.object(handler.time, "time", return_value=now):
            handler.send_message("room-1", "guest-1", {"body": "See you next episode"})

        self.assertEqual(table.put_item.call_args.kwargs["Item"]["expires_at"], now + 300)

    def test_expiring_room_cleans_members_messages_media_and_invites(self):
        room = {"pk": "ROOM#room-1", "sk": "META", "id": "room-1", "entity": "room"}
        member = {"pk": "ROOM#room-1", "sk": "MEMBER#guest-1", "entity": "membership", "user_id": "guest-1"}
        message = {"pk": "ROOM#room-1", "sk": "MSG#one", "entity": "message", "id": "message-1", "media_path": "room-1/guest-1/image.png"}
        invite = {"pk": "INVITE#invite-1", "sk": "META", "room_id": "room-1"}
        reaction = {"pk": "MESSAGE#message-1", "sk": "REACTION#guest-2#🔥"}
        table = Mock()
        table.query.return_value = {"Items": [reaction]}
        with patch.object(handler, "table", table), \
             patch.object(handler, "query_room_items", return_value=[room, member, message]), \
             patch.object(handler, "query_room_media", return_value=[]), \
             patch.object(handler, "query_user_invites", return_value=[invite]), \
             patch.object(handler, "s3") as s3, patch.dict(os.environ, {"MEDIA_BUCKET": "test-media"}):
            deleted_messages = handler.purge_room(room)

        self.assertEqual(deleted_messages, 1)
        s3.delete_object.assert_called_once_with(Bucket="test-media", Key=message["media_path"])
        deleted_keys = [call.kwargs["Key"] for call in table.delete_item.call_args_list]
        self.assertIn({"pk": member["pk"], "sk": member["sk"]}, deleted_keys)
        self.assertIn({"pk": invite["pk"], "sk": invite["sk"]}, deleted_keys)
        self.assertIn({"pk": reaction["pk"], "sk": reaction["sk"]}, deleted_keys)

    def test_invalid_json_returns_400(self):
        result = handler.lambda_handler({
            "rawPath": "/api/session",
            "requestContext": {"http": {"method": "POST"}},
            "body": "{"
        }, None)

        self.assertEqual(result["statusCode"], 400)
        self.assertIn("could not be read", json.loads(result["body"])["error"])

    def test_publish_event_uses_generated_appsync_http_hostname(self):
        urlopen = MagicMock()
        urlopen.return_value.__enter__.return_value.status = 200
        with patch.dict(os.environ, {
            "EVENTS_API_HTTP_HOST": "generated.appsync-api.ap-south-1.amazonaws.com",
            "AWS_REGION": "ap-south-1"
        }), patch("urllib.request.urlopen", urlopen), \
             patch.object(handler, "SigV4Auth"), \
             patch.object(handler.boto3, "Session") as session:
            session.return_value.get_credentials.return_value.get_frozen_credentials.return_value = Mock()
            handler.publish_event("global", {"id": "message-1"})

        request = urlopen.call_args.args[0]
        self.assertEqual(request.full_url, "https://generated.appsync-api.ap-south-1.amazonaws.com/event")
        body = json.loads(request.data.decode("utf-8"))
        self.assertEqual(body["channel"], "/chat/global")
        self.assertEqual(json.loads(body["events"][0]), {"id": "message-1"})

    def test_non_object_json_returns_400(self):
        result = handler.lambda_handler({
            "rawPath": "/api/session",
            "requestContext": {"http": {"method": "POST"}},
            "body": "[]"
        }, None)

        self.assertEqual(result["statusCode"], 400)
        self.assertIn("JSON object", json.loads(result["body"])["error"])

    @patch.object(handler, "profile_item", return_value={"display_name": "Mochi"})
    @patch.object(handler, "require_member")
    @patch.object(handler, "message_item_by_id", return_value={"id": "message-1", "room_id": "global"})
    @patch.object(handler, "app_user", return_value="guest-1")
    def test_report_has_expiry_and_review_index(self, _user, _message, _member, _profile):
        table = Mock()
        with patch.object(handler, "table", table), patch.object(handler.time, "time", return_value=1_800_000_000):
            result = handler.handle_api({
                "rawPath": "/api/messages/message-1/report",
                "requestContext": {"http": {"method": "POST"}},
                "body": json.dumps({"reason": "Spoiler without a warning"})
            })

        self.assertEqual(result["statusCode"], 201)
        item = table.put_item.call_args.kwargs["Item"]
        self.assertEqual(item["gsi1pk"], "REPORTS")
        self.assertEqual(item["expires_at"], 1_800_000_000 + handler.REPORT_TTL)
        self.assertEqual(item["status"], "pending")
        self.assertEqual(item["reporter_name"], "Mochi")

    def test_moderation_requires_the_shared_key(self):
        with patch.object(handler, "get_moderator_secret", return_value=b"test-key"):
            with self.assertRaises(handler.ChatError) as error:
                handler.moderation_response({"headers": {}}, "GET", "/api/moderation/reports", {})

        self.assertEqual(error.exception.status, 401)

    def test_rest_api_event_removes_stage_prefix(self):
        with patch.object(handler, "ensure_global_room"), \
                patch.object(handler, "query_user_memberships", return_value=[]), \
                patch.object(handler, "app_user", return_value="guest-1"):
            result = handler.handle_api({
                "path": "/prod/api/rooms/members",
                "httpMethod": "GET",
                "requestContext": {"stage": "prod"}
            })

        self.assertEqual(result["statusCode"], 200)
        self.assertEqual(json.loads(result["body"]), {"memberships": []})

    @patch.object(handler, "member_item", return_value=None)
    @patch.object(handler, "room_item", return_value={"id": "private-room"})
    def test_private_invite_use_and_membership_are_one_transaction(self, _room, _member):
        invite = {"room_id": "private-room", "expires_at": 1_900_000_000, "uses": 0, "max_uses": 50}
        table = Mock(name="chat-table")
        table.name = "test-chat-table"
        table.get_item.return_value = {"Item": invite}
        ddb = Mock()
        with patch.object(handler, "table", table), patch.object(handler, "ddb", ddb), patch.object(handler.time, "time", return_value=1_800_000_000):
            result = handler.join_private("guest-1", "invite-code")

        self.assertEqual(result, {"room_id": "private-room"})
        items = ddb.meta.client.transact_write_items.call_args.kwargs["TransactItems"]
        self.assertEqual(len(items), 2)
        self.assertIn("Update", items[0])
        self.assertIn("Put", items[1])

    @patch.object(handler, "publish_event")
    @patch.object(handler, "require_member")
    @patch.object(handler, "message_item_by_id")
    def test_reaction_add_uses_a_transaction(self, message_lookup, _member, _publish):
        original = {"id": "message-1", "room_id": "global", "pk": "ROOM#global", "sk": "MSG#one", "user_id": "guest-2", "display_name": "Neko", "body": "Nice episode", "created_at": "2026-01-01T00:00:00+00:00", "reactions": {}}
        updated = {**original, "reactions": {"🔥": 1}}
        message_lookup.side_effect = [original, updated]
        table = Mock(name="chat-table")
        table.name = "test-chat-table"
        table.get_item.return_value = {}
        ddb = Mock()
        with patch.object(handler, "table", table), patch.object(handler, "ddb", ddb):
            result = handler.toggle_reaction("message-1", "guest-1", "🔥")

        self.assertEqual(result, {"🔥": 1})
        items = ddb.meta.client.transact_write_items.call_args.kwargs["TransactItems"]
        self.assertEqual(len(items), 2)
        self.assertIn("Put", items[0])
        self.assertIn("Update", items[1])

    @patch.object(handler, "query_all_rooms", return_value=[])
    @patch.object(handler, "reports_for_user", return_value=[])
    @patch.object(handler, "query_user_invites", return_value=[{"pk": "INVITE#code", "sk": "META"}])
    @patch.object(handler, "query_room_messages")
    @patch.object(handler, "query_user_memberships", return_value=[{"pk": "ROOM#global", "sk": "MEMBER#guest-1", "room_id": "global"}])
    @patch.object(handler, "profile_item", return_value={"display_name": "Mochi"})
    def test_data_delete_removes_profile_membership_message_and_invite(self, _profile, _memberships, room_messages, _invites, _reports, _rooms):
        room_messages.return_value = [{"id": "message-1", "pk": "ROOM#global", "sk": "MSG#one", "user_id": "guest-1"}]
        table = Mock()
        table.query.return_value = {"Items": []}
        with patch.object(handler, "table", table):
            result = handler.delete_guest_data("guest-1")

        self.assertEqual(result["deleted_messages"], 1)
        self.assertEqual(result["removed_reactions"], 0)
        self.assertTrue(any(call.kwargs.get("Key") == {"pk": "INVITE#code", "sk": "META"} for call in table.delete_item.call_args_list))
        self.assertTrue(any(call.kwargs.get("Key") == {"pk": "USER#guest-1", "sk": "PROFILE"} for call in table.delete_item.call_args_list))


    def test_send_message_includes_a_reply_preview_from_the_same_room(self):
        parent = {
            "id": "parent-1", "room_id": "global", "display_name": "Sora",
            "body": "Loved that scene", "media_kind": None, "is_spoiler": False
        }
        table = Mock()
        with patch.object(handler, "require_profile", return_value={"display_name": "Mochi"}), \
             patch.object(handler, "require_member", return_value={"id": "global"}), \
             patch.object(handler, "message_item_by_id", return_value=parent), \
             patch.object(handler, "publish_event"), \
             patch.object(handler, "table", table), \
             patch.object(handler.time, "time", return_value=1_800_000_000):
            result = handler.send_message("global", "guest-1", {"body": "Same!", "reply_to_id": "parent-1"})

        expected = {
            "id": "parent-1", "display_name": "Sora", "body": "Loved that scene",
            "media_kind": None, "is_spoiler": False
        }
        self.assertEqual(table.put_item.call_args.kwargs["Item"]["reply_to"], expected)
        self.assertEqual(result["reply_to"], expected)

    def test_send_message_rejects_replies_from_another_room(self):
        with patch.object(handler, "require_member"), \
             patch.object(handler, "require_profile", return_value={"display_name": "Mochi"}), \
             patch.object(handler, "message_item_by_id", return_value={"id": "parent-1", "room_id": "other"}):
            with self.assertRaises(handler.ChatError) as error:
                handler.send_message("global", "guest-1", {"body": "Same!", "reply_to_id": "parent-1"})

        self.assertEqual(error.exception.status, 404)


    def test_moderation_allows_usa_anime_club_room_and_invite_links(self):
        allowed_messages = [
            "Room: https://usaanimeclub.com/rooms/frieren",
            "Invite: https://chat.usaanimeclub.com/invite/abc123",
            "Invite: www.usaanimeclub.com/invite/abc123",
        ]
        for body in allowed_messages:
            with self.subTest(body=body):
                self.assertIsNone(handler.message_moderation_reason(body))

    def test_moderation_blocks_external_and_lookalike_links(self):
        blocked_messages = [
            "Visit https://example.com",
            "Visit www.example.org",
            "Visit example.net",
            "Visit https://usaanimeclub.com.evil.example",
        ]
        for body in blocked_messages:
            with self.subTest(body=body):
                self.assertIn("External links", handler.message_moderation_reason(body))

    def test_moderation_blocks_obfuscated_external_links(self):
        for body in ("Open hxxps://example.com", "Open example[.]com"):
            with self.subTest(body=body):
                self.assertIn("External links", handler.message_moderation_reason(body))

    def test_moderation_blocks_common_promotional_phrases(self):
        blocked_messages = (
            "Follow me on Instagram",
            "Join our Discord",
            "Order now",
            "DM me for prices",
        )
        for body in blocked_messages:
            with self.subTest(body=body):
                self.assertIn("Promotional messages", handler.message_moderation_reason(body))

    def test_moderation_allows_ordinary_anime_discussion(self):
        self.assertIsNone(handler.message_moderation_reason("I liked the new episode's pacing."))

    @patch.object(handler, "require_member", return_value={"id": "global"})
    @patch.object(handler, "require_profile", return_value={"display_name": "Mochi"})
    @patch.object(handler, "publish_event")
    def test_rejected_external_link_is_never_saved_or_published(self, publish, _profile, _member):
        table = Mock()
        with patch.object(handler, "table", table):
            with self.assertRaises(handler.ChatError) as error:
                handler.send_message("global", "guest-1", {"body": "E2E check https://example.invalid"})

        self.assertEqual(error.exception.status, 422)
        table.put_item.assert_not_called()
        publish.assert_not_called()

    @patch.object(handler, "require_member", return_value={"id": "global"})
    @patch.object(handler, "require_profile", return_value={"display_name": "Mochi"})
    @patch.object(handler, "publish_event")
    def test_allowed_club_link_can_be_sent(self, publish, _profile, _member):
        table = Mock()
        with patch.object(handler, "table", table):
            message = handler.send_message(
                "global", "guest-1",
                {"body": "USA Anime Club invite: https://usaanimeclub.com/invite/abc123"}
            )

        self.assertIn("usaanimeclub.com/invite/abc123", message["body"])
        table.put_item.assert_called_once()
        publish.assert_called_once()


if __name__ == "__main__":
    unittest.main()


