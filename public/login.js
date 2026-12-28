const $ = (id) => document.getElementById(id);
const signup = location.pathname === "/signup";
const form = $("form");

$("title").textContent = signup ? "Create your account" : "Log in";
$("submit").textContent = signup ? "Create account" : "Log in";
$("ask").textContent = signup ? "Already have an account?" : "New here?";
$("other").textContent = signup ? "Log in" : "Create an account";
$("other").href = signup ? "/login" : "/signup";
form.password.autocomplete = signup ? "new-password" : "current-password";
if (signup) form.password.placeholder = "At least 8 characters";
else $("name-row").remove();

form.onsubmit = async (e) => {
  e.preventDefault();
  $("error").textContent = "";
  $("submit").disabled = true;
  try {
    const res = await fetch(signup ? "/api/signup" : "/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    location.href = "/";
  } catch (err) {
    $("error").textContent = err instanceof TypeError ? "Couldn't reach PayAgent. Try again." : err.message;
    $("submit").disabled = false;
  }
};
