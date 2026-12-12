import http from 'node:http';

const request = http.request({ socketPath: '/review.sock', method: 'POST', path: '/review' }, async response => {
  try {
    if (response.statusCode !== 200) throw new Error();
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    process.stdout.write(JSON.stringify(result));
  } catch { process.exitCode = 1; }
});
request.on('error', () => { process.exitCode = 1; });
request.end();
