$ErrorActionPreference = 'Stop'
$hostName = [Environment]::GetEnvironmentVariable('PAPEREAD_SSH_HOST','User')
$userName = [Environment]::GetEnvironmentVariable('PAPEREAD_SSH_USER','User')
$port = [Environment]::GetEnvironmentVariable('PAPEREAD_SSH_PORT','User')
$key = [Environment]::GetEnvironmentVariable('PAPEREAD_SSH_KEY','User')
$knownHosts = [Environment]::GetEnvironmentVariable('PAPEREAD_SSH_KNOWN_HOSTS','User')
if (!$hostName -or !$userName -or !$port -or !$key -or !$knownHosts) { throw 'Configure the authorized Paperead SSH environment first.' }
& ssh -tt -o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$knownHosts" -i $key -p $port "$userName@$hostName" '/opt/paperead-feedback-relay/configure-mail.sh'
if ($LASTEXITCODE -ne 0) { throw 'Feedback SMTP setup did not complete.' }
