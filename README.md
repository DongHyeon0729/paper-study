# 논문 학습

영어 논문을 **내 수준에 맞는 한국어 설명**으로 공부하는 Mac 앱입니다. 모르는 단어와 문장만 익힐 때까지 복습합니다.

![왼쪽에는 논문의 문장, 오른쪽에는 한국어 설명과 먼저 학습할 단어가 표시된 화면](docs/card.png)

## 설치

**터미널** 앱에 아래 한 줄을 붙여 넣고 Enter를 누르세요. 업데이트할 때도 같은 줄을 실행합니다.

```sh
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/DongHyeon0729/paper-study/main/install.sh)"
```

| 항목 | 조건 |
| --- | --- |
| Mac | Apple 칩(M1 이후), macOS 15 이상 |
| Claude | [유료 구독](https://claude.com/pricing) |

## 사용

1. **논문 학습** 앱을 열고 PDF를 끌어 놓습니다.
2. **학습 준비**를 선택하고 지식수준을 입력합니다. 89쪽 논문은 준비하는 데 약 10분 걸립니다.
3. 카드를 보고 **안다** 또는 **모른다**를 선택합니다.

> [!WARNING]
> 논문 내용이 Claude에 전송됩니다. 공개되지 않은 논문은 전송해도 되는지 먼저 확인하세요.

- Claude 구독의 사용 한도가 차감됩니다. Claude Code에 API 키를 설정했다면 API 요금이 청구될 수 있습니다.
- 설명은 AI가 작성하므로 틀릴 수 있습니다.
- 스캔한 PDF는 지원하지 않습니다.

<details>
<summary>삭제</summary>

```sh
rm -rf ~/Applications/"논문 학습.app" ~/.paper-study
```

학습 기록과 앱에 추가한 PDF도 삭제하려면 다음 줄도 실행합니다. 복원할 수 없습니다.

```sh
rm -rf ~/Library/"Application Support"/paper-study
```

</details>

## 라이선스

[MIT](LICENSE). Anthropic과 관련이 없는 개인 프로젝트입니다.

그림의 논문은 [BERT](https://aclanthology.org/N19-1423/)(Devlin 외, 2019)이며, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ko)에 따라 일부를 발췌하고 강조했습니다.
