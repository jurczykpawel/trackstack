___TERMS_OF_SERVICE___

By creating or modifying this file you agree to the Google Tag Manager Community Template Gallery Developer Terms of Service available at https://developers.google.com/tag-manager/gallery-tos


___INFO___

{
  "type": "MACRO",
  "id": "cvt_temp_public_id",
  "version": 1,
  "securityGroups": [],
  "displayName": "${label} - marketing consent value",
  "containerContexts": [
    "WEB"
  ]
}


___TEMPLATE_PARAMETERS___

[
  {
    "type": "TEXT",
    "name": "categories",
    "displayName": "categories",
    "simpleValueType": true
  }
]


___SANDBOXED_JS_FOR_WEB_TEMPLATE___

const categories = data.categories || [];
return categories.indexOf('marketing') !== -1 ? 'true' : 'false';


___WEB_PERMISSIONS___

[]


___TESTS___

scenarios: []


___NOTES___

${label} first-party tracking variables (copy of WiR).


