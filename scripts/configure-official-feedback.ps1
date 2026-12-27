# Use the existing authorized Paperead SSH identity. The new token is entered in an
# interactive hidden prompt on the server, never saved locally or passed as an argument.
$ErrorActionPreference = 'Stop'
$hostName = [Environment]::GetEnvironmentVariable('PAPEREAD_SSH_HOST','User')
$userName = [Environment]::GetEnvironmentVariable('PAPEREAD_SSH_USER','User')
$port = [Environment]::GetEnvironmentVariable('PAPEREAD_SSH_PORT','User')
$key = [Environment]::GetEnvironmentVariable('PAPEREAD_SSH_KEY','User')
$knownHosts = [Environment]::GetEnvironmentVariable('PAPEREAD_SSH_KNOWN_HOSTS','User')
if (!$hostName -or !$userName -or !$port -or !$key -or !$knownHosts -or !(Test-Path -LiteralPath $key) -or !(Test-Path -LiteralPath $knownHosts)) { throw 'Configure the authorized Paperead SSH environment first.' }
& ssh -tt -o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$knownHosts" -i $key -p $port "$userName@$hostName" '/opt/paperead-feedback-relay/configure-token.sh'
if ($LASTEXITCODE -ne 0) { throw 'Feedback setup did not complete.' }
