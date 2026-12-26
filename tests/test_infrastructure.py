import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class RestApiCorsTemplateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.template = json.loads((ROOT / "aws-backend" / "template.json").read_text(encoding="utf-8"))
        cls.resources = cls.template["Resources"]

    def test_chat_lambda_uses_generated_appsync_http_endpoint(self):
        variables = self.resources["ChatHandler"]["Properties"]["Environment"]["Variables"]
        self.assertEqual(variables["EVENTS_API_HTTP_HOST"], {"Fn::GetAtt": ["EventsApi", "Dns.Http"]})
        self.assertNotIn("EVENTS_API_ID", variables)

    def test_event_publish_policy_targets_chat_namespace(self):
        statement = self.resources["AppSyncPublishPolicy"]["Properties"]["PolicyDocument"]["Statement"][0]
        self.assertEqual(
            statement["Resource"],
            {"Fn::Sub": "arn:${AWS::Partition}:appsync:${AWS::Region}:${AWS::AccountId}:apis/${EventsApi.ApiId}/channelNamespace/chat"},
        )

    def test_options_uses_mock_integration_with_cors_headers(self):
        method = self.resources["RestOptionsMethod"]["Properties"]
        self.assertEqual(method["HttpMethod"], "OPTIONS")
        self.assertEqual(method["AuthorizationType"], "NONE")
        integration = method["Integration"]
        self.assertEqual(integration["Type"], "MOCK")
        response = integration["IntegrationResponses"][0]
        headers = response["ResponseParameters"]
        self.assertIn("authorization,content-type,x-moderator-key", headers["method.response.header.Access-Control-Allow-Headers"])
        self.assertIn("GET,POST,PUT,DELETE,OPTIONS", headers["method.response.header.Access-Control-Allow-Methods"])
        self.assertEqual(response["StatusCode"], "204")

    def test_stage_uses_deployment_that_includes_options_method(self):
        deployment = self.resources["RestDeploymentWithExplicitSiteCors"]
        self.assertIn("RestOptionsMethod", deployment["DependsOn"])
        self.assertEqual(self.resources["RestStage"]["Properties"]["DeploymentId"], {"Ref": "RestDeploymentWithExplicitSiteCors"})


    def test_production_lambda_handlers_match_packaged_modules(self):
        workflow = (ROOT / ".github" / "workflows" / "deploy-production-backend.yml").read_text(encoding="utf-8")
        self.assertIn('"ChatHandler": "handler.lambda_handler"', workflow)
        self.assertIn('"EventAuthorizer": "authorizer.lambda_handler"', workflow)
        self.assertIn('package.write("aws-backend/handler.py", arcname="handler.py")', workflow)
        self.assertIn('package.write("aws-backend/authorizer.py", arcname="authorizer.py")', workflow)

    def test_inline_lambda_handlers_match_zipfile_module_name(self):
        chat_handler = self.resources["ChatHandler"]["Properties"]
        self.assertEqual(chat_handler["Code"].get("ZipFile"), "__HANDLER_SOURCE__")
        self.assertEqual(chat_handler["Handler"], "index.lambda_handler")

        event_authorizer = self.resources["EventAuthorizer"]["Properties"]
        self.assertEqual(event_authorizer["Code"].get("ZipFile"), "__AUTH_SOURCE__")
        self.assertEqual(event_authorizer["Handler"], "index.lambda_handler")


if __name__ == "__main__":
    unittest.main()
