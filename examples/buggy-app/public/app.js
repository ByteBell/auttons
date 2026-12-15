document.getElementById('signup').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await fetch('/api/signup', { method: 'POST', body: JSON.stringify({ email: document.getElementById('email').value }) });
  document.getElementById('signup-msg').textContent = r.ok ? 'Account created!' : 'Please enter an email';
});
document.getElementById('load').addEventListener('click', async () => {
  const r = await fetch('/api/todos');
  const data = await r.json();
  document.getElementById('list').innerHTML = data.map((t) => `<li>${t.title}</li>`).join('');  // throws when API fails
});
// BUG: "Clear completed" (#clear) has no click handler at all.
