
stty -echo; printf '\033]777;awb;environment\007'
__pello_env=''
while IFS= read -r __pello_line; do
  [ "$__pello_line" = . ] && break
  __pello_env+="$__pello_line"
done

while IFS= read -r -d '' __pello_entry; do
  export "$__pello_entry"
done < <(printf %s "$__pello_env" | base64 -d)
unset __pello_env __pello_line __pello_entry

stty echo
printf '\033]777;awb;environment-applied\007'
