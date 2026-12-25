param(
  [ValidateSet("preview", "production")]
  [string]$Environment = "preview",
  [string]$Profile = "usaanimeclub",
  [string]$Region = "ap-south-1"
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$templatePath = Join-Path $projectRoot "aws-backend\template.json"
$operationsTemplatePath = Join-Path $projectRoot "aws-backend\operations-template.json"
$handlerPath = Join-Path $projectRoot "aws-backend\handler.py"
$authorizerPath = Join-Path $projectRoot "aws-backend\authorizer.py"
$workPath = Join-Path $projectRoot "work"
$generatedPath = Join-Path $workPath "usaanimeclub-backend-template.generated.json"
$stackName = "usaanimeclub-realtime-$Environment"
$appName = "usaanimeclub"

New-Item -ItemType Directory -Path $workPath -Force | Out-Null
$templateJson = (Get-Content -LiteralPath $templatePath -Raw).Replace("preview", $Environment)
$template = $templateJson | ConvertFrom-Json
$template.Resources.ChatHandler.Properties.Code.ZipFile = Get-Content -LiteralPath $handlerPath -Raw
$template.Resources.EventAuthorizer.Properties.Code.ZipFile = Get-Content -LiteralPath $authorizerPath -Raw
$template | ConvertTo-Json -Depth 100 | Set-Content -LiteralPath $generatedPath -Encoding utf8

& aws cloudformation deploy --stack-name $stackName --template-file $generatedPath --region $Region --profile $Profile --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset --tags Product=usaanimeclub Environment=$Environment
if ($LASTEXITCODE -ne 0) { throw "CloudFormation deployment failed." }

$outputsJson = & aws cloudformation describe-stacks --stack-name $stackName --query "Stacks[0].Outputs" --output json --region $Region --profile $Profile
if ($LASTEXITCODE -ne 0) { throw "Could not read the backend stack outputs." }
$outputs = $outputsJson | ConvertFrom-Json
$apiUrl = ($outputs | Where-Object OutputKey -eq "ChatApiUrl").OutputValue
$eventsApiId = ($outputs | Where-Object OutputKey -eq "EventsApiId").OutputValue
$eventsApiDnsJson = & aws appsync get-api --api-id $eventsApiId --query "api.dns" --output json --region $Region --profile $Profile
if ($LASTEXITCODE -ne 0) { throw "Could not read the AppSync Events endpoint hostnames." }
$eventsApiDns = $eventsApiDnsJson | ConvertFrom-Json
$eventsApiHttpHost = $eventsApiDns.HTTP
$eventsApiRealtimeHost = $eventsApiDns.REALTIME
$restApiName = ($outputs | Where-Object OutputKey -eq "RestApiName").OutputValue
$chatHandlerName = ($outputs | Where-Object OutputKey -eq "ChatHandlerName").OutputValue
if (-not $apiUrl -or -not $eventsApiId -or -not $eventsApiHttpHost -or -not $eventsApiRealtimeHost -or -not $restApiName -or -not $chatHandlerName) { throw "The backend stack did not return the expected endpoints and monitoring identifiers." }

$operationsStackName = "usaanimeclub-operations-$Environment"
& aws cloudformation deploy --stack-name $operationsStackName --template-file $operationsTemplatePath --parameter-overrides "Environment=$Environment" "ChatHandlerName=$chatHandlerName" "RestApiName=$restApiName" --region $Region --profile $Profile --no-fail-on-empty-changeset --tags Product=usaanimeclub Environment=$Environment
if ($LASTEXITCODE -ne 0) { throw "CloudWatch operations stack deployment failed." }

& aws amplifygen3 var set USAA_CHAT_API_URL $apiUrl --app $appName --env $Environment --region $Region --profile $Profile
if ($LASTEXITCODE -ne 0) { throw "Could not set the $Environment chat API URL in Amplify." }
& aws amplifygen3 var set USAA_EVENTS_API_ID $eventsApiId --app $appName --env $Environment --region $Region --profile $Profile
if ($LASTEXITCODE -ne 0) { throw "Could not set the $Environment AppSync Events API ID in Amplify." }
& aws amplifygen3 var set USAA_EVENTS_API_HTTP_HOST $eventsApiHttpHost --app $appName --env $Environment --region $Region --profile $Profile
if ($LASTEXITCODE -ne 0) { throw "Could not set the $Environment AppSync HTTP endpoint host in Amplify." }
& aws amplifygen3 var set USAA_EVENTS_API_REALTIME_HOST $eventsApiRealtimeHost --app $appName --env $Environment --region $Region --profile $Profile
if ($LASTEXITCODE -ne 0) { throw "Could not set the $Environment AppSync realtime endpoint host in Amplify." }
& aws amplifygen3 var set USAA_AWS_REGION $Region --app $appName --env $Environment --region $Region --profile $Profile
if ($LASTEXITCODE -ne 0) { throw "Could not set the $Environment AWS region in Amplify." }
& aws amplifygen3 var set USAA_ENVIRONMENT $Environment --app $appName --env $Environment --region $Region --profile $Profile
if ($LASTEXITCODE -ne 0) { throw "Could not set the $Environment build environment in Amplify." }

Write-Output "$Environment backend and Amplify variables are ready."
Write-Output "Chat API: $apiUrl"
Write-Output "AppSync Events API ID: $eventsApiId"
Write-Output "AppSync Events HTTP host: $eventsApiHttpHost"
Write-Output "AppSync Events realtime host: $eventsApiRealtimeHost"


